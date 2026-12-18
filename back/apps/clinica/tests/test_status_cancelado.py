"""
Status ``CANCELADO``: o agendamento fica registrado, mas é "como se tivesse sido
excluído" — não gera produção, não entra em totais e libera o horário.

Diferente do ``DESMARCADO``, que pode gerar cobrança (cancelamento tardio < 8h)
e exige parecer, o ``CANCELADO`` nunca cobra e o parecer é opcional.
"""
from datetime import date, datetime, time, timedelta
from decimal import Decimal

import pytest
from django.db import connection
from django.db.migrations.executor import MigrationExecutor
from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APIClient

from apps.clinica.models import Agendamento, Producao, StatusAgendamento as SA
from apps.financeiro.models import FormaPagamento, PagamentoAgendamento
from apps.pacientes.models import Paciente

pytestmark = pytest.mark.django_db

URL_DASHBOARD = "/api/dashboard/terapeuta/"
URL_RELATORIO_PRODUCAO = "/api/relatorio-producao/"
URL_PRODUCOES = "/api/producoes/"


# ---------------------------------------------------------------------------
# Fixtures
# ---------------------------------------------------------------------------

@pytest.fixture
def api(db):
    """Cliente autenticado como o usuário informado."""

    def _cliente(usuario):
        cliente = APIClient()
        cliente.force_authenticate(user=usuario)
        return cliente

    return _cliente


@pytest.fixture
def paciente(db):
    return Paciente.objects.create(nome_completo="Paciente Teste", data_nascimento="2015-01-01")


@pytest.fixture
def sala(cria_sala):
    return cria_sala()


@pytest.fixture
def servico(cria_servico):
    return cria_servico(valor_clinica="150.00", valor_repasse="90.00")


@pytest.fixture
def cria_agendamento(paciente, profissional, sala, servico):
    """Fábrica de agendamentos do profissional padrão (o signal roda no ``save``)."""

    def _cria(status=SA.AGENDADO, data=None, inicio=time(10, 0), **extra):
        data = data or date.today() + timedelta(days=2)
        fim = datetime.combine(data, inicio) + timedelta(minutes=servico.duracao_minutos)
        return Agendamento.objects.create(
            paciente=paciente,
            profissional=profissional,
            sala=sala,
            servico=servico,
            data=data,
            horario_inicio=inicio,
            horario_fim=fim.time(),
            status=status,
            **extra,
        )

    return _cria


def _cancelar(agendamento: Agendamento) -> Agendamento:
    agendamento.status = SA.CANCELADO
    agendamento.save()
    return agendamento


def _pagar(agendamento: Agendamento, registrado_por) -> PagamentoAgendamento:
    return PagamentoAgendamento.objects.create(
        agendamento=agendamento,
        valor_pago=Decimal("150.00"),
        forma_pagamento=FormaPagamento.PIX,
        valor_repasse_calculado=Decimal("90.00"),
        registrado_por=registrado_por,
    )


# ---------------------------------------------------------------------------
# Enum
# ---------------------------------------------------------------------------

def test_enum_tem_cancelado_com_rotulo():
    assert SA.CANCELADO == "CANCELADO"
    assert SA.CANCELADO.label == "Cancelado"


# ---------------------------------------------------------------------------
# Ledger de produção (signal)
# ---------------------------------------------------------------------------

def test_cancelado_nao_gera_producao(cria_agendamento):
    ag = cria_agendamento(SA.CANCELADO)
    assert not Producao.objects.filter(agendamento=ag).exists()


@pytest.mark.parametrize("status_anterior", [SA.ATENDIDO, SA.FALTA])
def test_cancelar_remove_producao_existente(cria_agendamento, status_anterior):
    """Atendido/falta geram cobrança; ao cancelar, o lançamento sai do ledger."""
    ag = cria_agendamento(status_anterior, parecer_status="Justificativa")
    assert Producao.objects.filter(agendamento=ag).exists()

    _cancelar(ag)

    assert not Producao.objects.filter(agendamento=ag).exists()
    # O agendamento continua no banco, só que cancelado.
    ag.refresh_from_db()
    assert ag.status == SA.CANCELADO


def test_cancelado_em_cima_da_hora_nao_cobra(cria_agendamento):
    """
    Contraste com DESMARCADO: a menos de 8h do início, desmarcar cobra
    "Cancelamento Tardio"; cancelar nunca cobra.
    """
    inicio = timezone.localtime() + timedelta(hours=2)
    ag = cria_agendamento(
        SA.DESMARCADO,
        data=inicio.date(),
        inicio=time(inicio.hour, 0),
        parecer_status="Avisou em cima da hora",
    )
    assert Producao.objects.filter(agendamento=ag).exists()

    _cancelar(ag)

    assert not Producao.objects.filter(agendamento=ag).exists()


def test_voltar_de_cancelado_para_atendido_gera_producao(cria_agendamento):
    """Status é livre: um cancelamento corrigido volta a gerar produção."""
    ag = _cancelar(cria_agendamento(SA.ATENDIDO))

    ag.status = SA.ATENDIDO
    ag.save()

    assert Producao.objects.filter(agendamento=ag).exists()


# ---------------------------------------------------------------------------
# API de agendamentos
# ---------------------------------------------------------------------------

def test_patch_para_cancelado_nao_exige_parecer(cliente_autenticado, cria_agendamento):
    ag = cria_agendamento()

    resp = cliente_autenticado.patch(
        reverse("agendamento-detail", args=[ag.id]), {"status": SA.CANCELADO}, format="json"
    )

    assert resp.status_code == 200, resp.data
    assert resp.data["status"] == SA.CANCELADO
    assert resp.data["status_display"] == "Cancelado"


def test_cancelado_continua_na_listagem_e_no_filtro(cliente_autenticado, cria_agendamento):
    """Não é apagado: aparece na listagem e pode ser filtrado por status."""
    cancelado = cria_agendamento(SA.CANCELADO, inicio=time(10, 0))
    cria_agendamento(SA.AGENDADO, inicio=time(14, 0))

    todos = cliente_autenticado.get(reverse("agendamento-list"))
    filtrado = cliente_autenticado.get(reverse("agendamento-list"), {"status": SA.CANCELADO})

    assert cancelado.id in {item["id"] for item in todos.data}
    assert [item["id"] for item in filtrado.data] == [cancelado.id]


def test_cancelar_ignora_validacoes_de_grade(cliente_autenticado, cria_agendamento, paciente):
    """
    A tela reenvia o payload completo ao trocar o status. Cancelar não pode ser
    barrado por paciente inativo (nem conflito/ausência): a consulta sai da grade.
    """
    ag = cria_agendamento()
    paciente.ativo = False
    paciente.save()

    payload = {
        "paciente": ag.paciente_id,
        "profissional": ag.profissional_id,
        "sala": ag.sala_id,
        "servico": ag.servico_id,
        "data": str(ag.data),
        "horario_inicio": "10:00",
        "status": SA.CANCELADO,
    }
    resp = cliente_autenticado.patch(
        reverse("agendamento-detail", args=[ag.id]), payload, format="json"
    )

    assert resp.status_code == 200, resp.data


def test_cancelado_libera_o_horario(cliente_autenticado, cria_agendamento):
    ag = cria_agendamento(SA.CANCELADO)

    payload = {
        "paciente": ag.paciente_id,
        "profissional": ag.profissional_id,
        "sala": ag.sala_id,
        "servico": ag.servico_id,
        "data": str(ag.data),
        "horario_inicio": "10:00",
    }
    resp = cliente_autenticado.post(reverse("agendamento-list"), payload, format="json")

    assert resp.status_code == 201, resp.data


def test_reativar_cancelado_valida_conflito(cliente_autenticado, cria_agendamento):
    """Se o horário liberado já foi ocupado, voltar o cancelado para a grade é barrado."""
    cancelado = cria_agendamento(SA.CANCELADO)
    cria_agendamento(SA.AGENDADO)  # ocupou o mesmo horário

    resp = cliente_autenticado.patch(
        reverse("agendamento-detail", args=[cancelado.id]),
        {"status": SA.AGENDADO},
        format="json",
    )

    assert resp.status_code == 400


def test_cancelar_com_novo_horario_recalcula_o_fim(cliente_autenticado, cria_agendamento):
    """Fora da grade não valida conflito, mas o fim acompanha o novo início."""
    ag = cria_agendamento(inicio=time(10, 0))

    resp = cliente_autenticado.patch(
        reverse("agendamento-detail", args=[ag.id]),
        {"status": SA.CANCELADO, "horario_inicio": "15:00"},
        format="json",
    )

    assert resp.status_code == 200, resp.data
    ag.refresh_from_db()
    assert (ag.horario_inicio, ag.horario_fim) == (time(15, 0), time(15, 50))


def test_atendimento_pago_nao_pode_ser_cancelado(
    cliente_autenticado, usuario, cria_agendamento
):
    """
    Com baixa de pagamento, cancelar faria o dinheiro recebido sumir do
    repasse em silêncio: a API recusa e nada muda.
    """
    ag = cria_agendamento(SA.ATENDIDO)
    _pagar(ag, usuario)

    resp = cliente_autenticado.patch(
        reverse("agendamento-detail", args=[ag.id]), {"status": SA.CANCELADO}, format="json"
    )

    assert resp.status_code == 400
    assert "status" in resp.data
    ag.refresh_from_db()
    assert ag.status == SA.ATENDIDO
    assert Producao.objects.filter(agendamento=ag).exists()


# ---------------------------------------------------------------------------
# Totais e relatórios de produção
# ---------------------------------------------------------------------------

def test_producoes_nao_listam_cancelado(api, usuario, cria_agendamento):
    atendido = cria_agendamento(SA.ATENDIDO, inicio=time(9, 0))
    _cancelar(cria_agendamento(SA.ATENDIDO, inicio=time(11, 0)))

    resp = api(usuario).get(URL_PRODUCOES)

    assert resp.status_code == 200
    assert [item["agendamento"] for item in resp.data] == [atendido.id]


def test_producoes_ignoram_cancelado_mesmo_sem_signal(api, usuario, cria_agendamento):
    """``QuerySet.update`` não dispara o signal; a listagem ainda exclui o cancelado."""
    ag = cria_agendamento(SA.ATENDIDO)
    Agendamento.objects.filter(pk=ag.pk).update(status=SA.CANCELADO)
    assert Producao.objects.filter(agendamento=ag).exists()  # ledger fora de sincronia

    resp = api(usuario).get(URL_PRODUCOES)

    assert resp.data == []


def test_relatorio_producao_por_agendamento_ignora_cancelado(api, usuario, cria_agendamento):
    atendido = cria_agendamento(SA.ATENDIDO, inicio=time(9, 0))
    cria_agendamento(SA.CANCELADO, inicio=time(11, 0))

    sem_filtro = api(usuario).get(URL_RELATORIO_PRODUCAO)
    so_cancelados = api(usuario).get(URL_RELATORIO_PRODUCAO, {"status": SA.CANCELADO})

    assert [item["id"] for item in sem_filtro.data] == [atendido.id]
    assert so_cancelados.status_code == 200
    assert so_cancelados.data == []


def test_dashboard_nao_conta_cancelado(api, profissional, usuario, cria_agendamento):
    """Nem na contagem por status (total do mês) nem no repasse do mês."""
    hoje = date.today()
    atendido = cria_agendamento(SA.ATENDIDO, data=hoje, inicio=time(8, 0))
    _pagar(atendido, usuario)
    cancelado_pago = cria_agendamento(SA.ATENDIDO, data=hoje, inicio=time(10, 0))
    _pagar(cancelado_pago, usuario)
    _cancelar(cancelado_pago)
    cria_agendamento(SA.CANCELADO, data=hoje, inicio=time(14, 0))

    resp = api(profissional).get(URL_DASHBOARD)

    assert resp.status_code == 200
    assert SA.CANCELADO not in resp.data["por_status"]
    assert sum(resp.data["por_status"].values()) == 1
    assert Decimal(resp.data["repasse_mes"]) == Decimal("90.00")


def test_dashboard_proximas_consultas_sem_cancelado(api, profissional, cria_agendamento):
    cria_agendamento(SA.CANCELADO)

    resp = api(profissional).get(URL_DASHBOARD)

    assert resp.data["proximas_consultas"] == []


# ---------------------------------------------------------------------------
# Migração
# ---------------------------------------------------------------------------

MIGRACAO_ANTERIOR = ("clinica", "0011_agendamento_atendimento_finalizado_em_and_more")
MIGRACAO_CANCELADO = ("clinica", "0012_agendamento_status_cancelado")


@pytest.mark.django_db(transaction=True)
def test_migracao_cancelado_preserva_dados_e_e_reversivel(cria_agendamento):
    """
    A 0012 só acrescenta uma opção ao ``choices``: não reescreve dados nem
    esquema. Voltar para a 0011 (inclusive com linhas CANCELADO) e reaplicar
    preserva status e produção de todos os registros.
    """
    atendido = cria_agendamento(SA.ATENDIDO, inicio=time(8, 0))
    falta = cria_agendamento(SA.FALTA, inicio=time(9, 0), parecer_status="Não veio")
    agendado = cria_agendamento(SA.AGENDADO, inicio=time(11, 0))
    cancelado = cria_agendamento(SA.CANCELADO, inicio=time(14, 0))
    esperado = {
        atendido.id: SA.ATENDIDO,
        falta.id: SA.FALTA,
        agendado.id: SA.AGENDADO,
        cancelado.id: SA.CANCELADO,
    }
    producoes_antes = set(Producao.objects.values_list("agendamento_id", "valor"))

    executor = MigrationExecutor(connection)
    try:
        # Volta: desfaz a 0012 com um CANCELADO no banco (não pode perder a linha).
        executor.migrate([MIGRACAO_ANTERIOR])
        antigo = executor.loader.project_state([MIGRACAO_ANTERIOR]).apps
        assert dict(antigo.get_model("clinica", "Agendamento").objects.values_list(
            "id", "status"
        )) == esperado

        # Ida: reaplica a 0012.
        executor = MigrationExecutor(connection)
        executor.migrate([MIGRACAO_CANCELADO])
        estado = MigrationExecutor(connection).loader.project_state([MIGRACAO_CANCELADO])
        historico = estado.apps.get_model("clinica", "Agendamento")
        choices = dict(historico._meta.get_field("status").choices)
        assert choices.get("CANCELADO") == "Cancelado"
        assert dict(historico.objects.values_list("id", "status")) == esperado
    finally:
        executor = MigrationExecutor(connection)
        executor.migrate(executor.loader.graph.leaf_nodes())

    assert set(Producao.objects.values_list("agendamento_id", "valor")) == producoes_antes
    # O ``choices`` da migração é exatamente o do modelo (sem migração pendente de status).
    assert choices == dict(SA.choices)
