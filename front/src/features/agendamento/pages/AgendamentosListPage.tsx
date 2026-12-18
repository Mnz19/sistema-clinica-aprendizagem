/** Página de listagem de agendamentos (dia / semana / período personalizado). */
import { useCallback, useEffect, useMemo, useState } from "react"
import { useNavigate } from "react-router-dom"
import { CalendarCheckIcon, PlusIcon, SearchIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Drawer } from "@/components/ui/Drawer"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { AgendamentoAcoesMenu } from "@/features/agendamento/components/AgendamentoAcoesMenu"
import { AgendamentoForm } from "@/features/agendamento/components/AgendamentoForm"
import { ExcluirAgendamentoModal } from "@/features/agendamento/components/ExcluirAgendamentoModal"
import { StatusConfirmModal } from "@/features/agendamento/components/StatusConfirmModal"
import { TransferirAgendamentoModal } from "@/features/agendamento/components/TransferirAgendamentoModal"
import { ConfirmacaoBadge } from "@/features/agendamento/utils/confirmacao"
import { payloadAtualizacaoStatus } from "@/features/agendamento/utils/agendamentoPayload"
import { formatarData, formatarHorario } from "@/utils/format"
import { AgendamentoValidacaoError, iniciarAtendimento } from "@/services/agendamento"
import { mensagemDeErro } from "@/utils/apiError"
import { useAgendamentoStore } from "@/store/agendamentoStore"
import { useAuth } from "@/hooks/useAuth"
import { ehSuperAdmin } from "@/types/auth"
import { Select } from "@/components/ui/select"
import { STATUS_AGENDAMENTO, type Agendamento, type StatusAgendamento } from "@/types/agendamento"

type PeriodoVisualizacao = "hoje" | "semana" | "personalizado"

interface IntervaloDatas {
  inicio: string
  fim: string
}

interface StatusModalState {
  agendamento: Agendamento
  novoStatus: StatusAgendamento
}

function dataLocalISO(date = new Date()): string {
  const ano = date.getFullYear()
  const mes = String(date.getMonth() + 1).padStart(2, "0")
  const dia = String(date.getDate()).padStart(2, "0")
  return `${ano}-${mes}-${dia}`
}

function inicioSemanaISO(ref = new Date()): string {
  const d = new Date(ref)
  const diaSemana = d.getDay()
  const diff = diaSemana === 0 ? -6 : 1 - diaSemana
  d.setDate(d.getDate() + diff)
  return dataLocalISO(d)
}

function fimSemanaISO(ref = new Date()): string {
  const d = new Date(inicioSemanaISO(ref))
  d.setDate(d.getDate() + 6)
  return dataLocalISO(d)
}

function statusVariant(
  status: StatusAgendamento
): "default" | "secondary" | "success" | "destructive" | "outline" {
  switch (status) {
    case "CONFIRMADO":
    case "ATENDIDO":
      return "success"
    case "EM_ATENDIMENTO":
      return "secondary"
    case "DESMARCADO":
    case "FALTA":
      return "destructive"
    case "CANCELADO":
      return "outline"
    default:
      return "default"
  }
}

function paramsBusca(periodo: PeriodoVisualizacao, hoje: string, intervalo: IntervaloDatas) {
  if (periodo === "hoje") return { data: hoje, ordering: "horario_inicio" }
  if (periodo === "personalizado") {
    return { data__gte: intervalo.inicio, data__lte: intervalo.fim, ordering: "data,horario_inicio" }
  }
  return { ordering: "data,horario_inicio" }
}

/** Intervalo é válido quando as duas datas existem e o fim não vem antes do início. */
function intervaloValido({ inicio, fim }: IntervaloDatas): boolean {
  return Boolean(inicio && fim) && inicio <= fim
}

export default function AgendamentosListPage() {
  const navigate = useNavigate()
  const agendamentos = useAgendamentoStore((s) => s.agendamentos)
  const erro = useAgendamentoStore((s) => s.erro)
  const buscarAgendamentos = useAgendamentoStore((s) => s.buscarAgendamentos)
  const salvarAgendamento = useAgendamentoStore((s) => s.salvarAgendamento)
  const removerAgendamento = useAgendamentoStore((s) => s.removerAgendamento)

  const { user } = useAuth()
  const podeExcluir = ehSuperAdmin(user)

  const [periodo, setPeriodo] = useState<PeriodoVisualizacao>("semana")
  const [intervalo, setIntervalo] = useState<IntervaloDatas>(() => ({
    inicio: inicioSemanaISO(),
    fim: fimSemanaISO(),
  }))
  const [termoBusca, setTermoBusca] = useState("")
  const [filtroStatus, setFiltroStatus] = useState<StatusAgendamento | "">("")
  const [carregando, setCarregando] = useState(true)
  const [isDrawerOpen, setIsDrawerOpen] = useState(false)
  const [selectedAgendamentoId, setSelectedAgendamentoId] = useState<number | null>(null)
  const [statusModal, setStatusModal] = useState<StatusModalState | null>(null)
  const [salvandoStatus, setSalvandoStatus] = useState(false)
  const [erroParecerModal, setErroParecerModal] = useState<string | null>(null)
  const [erroStatusModal, setErroStatusModal] = useState<string | null>(null)
  const [transferAgendamento, setTransferAgendamento] = useState<Agendamento | null>(null)
  const [excluirAgendamento, setExcluirAgendamento] = useState<Agendamento | null>(null)
  const [excluindo, setExcluindo] = useState(false)
  const [erroExcluirModal, setErroExcluirModal] = useState<string | null>(null)

  const hoje = dataLocalISO()
  const inicioSemana = inicioSemanaISO()
  const fimSemana = fimSemanaISO()

  const refetch = useCallback(async () => {
    if (periodo === "personalizado" && !intervaloValido(intervalo)) return
    await buscarAgendamentos(paramsBusca(periodo, hoje, intervalo))
  }, [buscarAgendamentos, periodo, hoje, intervalo])

  useEffect(() => {
    const timer = setTimeout(() => {
      setCarregando(true)
      void refetch().finally(() => setCarregando(false))
    }, 300)
    return () => clearTimeout(timer)
  }, [refetch])

  const agendamentosPorPeriodo = useMemo(() => {
    if (periodo === "hoje") {
      return agendamentos.filter((a) => a.data === hoje)
    }
    if (periodo === "personalizado") {
      if (!intervaloValido(intervalo)) return []
      return agendamentos.filter((a) => a.data >= intervalo.inicio && a.data <= intervalo.fim)
    }
    return agendamentos.filter((a) => a.data >= inicioSemana && a.data <= fimSemana)
  }, [agendamentos, periodo, hoje, intervalo, inicioSemana, fimSemana])

  const agendamentosFiltrados = useMemo(() => {
    const termo = termoBusca.trim().toLowerCase()
    let lista = agendamentosPorPeriodo
    
    // Se nenhum filtro de status foi selecionado explicitamente, excluir DESMARCADO.
    // CANCELADO continua visível de propósito: é o histórico do que foi cancelado.
    if (filtroStatus) {
      lista = lista.filter((a) => a.status === filtroStatus)
    } else {
      lista = lista.filter((a) => a.status !== "DESMARCADO")
    }
    
    if (!termo) return lista
    return lista.filter((a) =>
      a.paciente_nome.toLowerCase().includes(termo)
    )
  }, [agendamentosPorPeriodo, termoBusca, filtroStatus])

  const agendamentoSelecionado = useMemo(
    () =>
      selectedAgendamentoId != null
        ? agendamentos.find((a) => a.id === selectedAgendamentoId)
        : undefined,
    [agendamentos, selectedAgendamentoId]
  )

  const tituloPeriodo =
    periodo === "hoje"
      ? `Hoje (${formatarData(hoje)})`
      : periodo === "personalizado"
        ? intervaloValido(intervalo)
          ? `Período (${formatarData(intervalo.inicio)} – ${formatarData(intervalo.fim)})`
          : "Período personalizado"
        : `Esta semana (${formatarData(inicioSemana)} – ${formatarData(fimSemana)})`

  const intervaloInvalido = periodo === "personalizado" && !intervaloValido(intervalo)

  function atualizarIntervalo(campo: keyof IntervaloDatas, valor: string) {
    setIntervalo((atual) => ({ ...atual, [campo]: valor }))
  }

  const fecharDrawer = useCallback(() => {
    setIsDrawerOpen(false)
    setSelectedAgendamentoId(null)
  }, [])

  function abrirEdicao(agendamento: Agendamento) {
    setSelectedAgendamentoId(agendamento.id)
    setIsDrawerOpen(true)
  }

  function abrirStatusRapido(agendamento: Agendamento, novoStatus: StatusAgendamento) {
    if (agendamento.status === novoStatus) return
    setErroParecerModal(null)
    setErroStatusModal(null)
    setStatusModal({ agendamento, novoStatus })
  }

  function fecharStatusModal() {
    if (salvandoStatus) return
    setStatusModal(null)
    setErroParecerModal(null)
    setErroStatusModal(null)
  }

  async function confirmarStatusRapido(parecer?: string) {
    if (!statusModal) return

    setSalvandoStatus(true)
    setErroParecerModal(null)
    setErroStatusModal(null)

    try {
      if (statusModal.novoStatus === "EM_ATENDIMENTO") {
        // Passa pela action dedicada para marcar o início do cronômetro e
        // ocupar a sala — um PATCH de status não gravaria esses dados.
        await iniciarAtendimento(statusModal.agendamento.id)
      } else {
        const payload = payloadAtualizacaoStatus(
          statusModal.agendamento,
          statusModal.novoStatus,
          parecer
        )
        await salvarAgendamento(payload, statusModal.agendamento.id)
      }
      await refetch()
      setStatusModal(null)
    } catch (err) {
      if (err instanceof AgendamentoValidacaoError) {
        const erroParecer = err.validacao.campos.parecer_status?.[0]
        if (erroParecer) {
          setErroParecerModal(erroParecer)
        } else {
          setErroStatusModal(err.validacao.mensagem)
        }
      } else {
        setErroStatusModal(mensagemDeErro(err, "Não foi possível alterar o status."))
      }
    } finally {
      setSalvandoStatus(false)
    }
  }

  async function aoSalvarDrawer() {
    await refetch()
    fecharDrawer()
  }

  function abrirExclusao(agendamento: Agendamento) {
    setErroExcluirModal(null)
    setExcluirAgendamento(agendamento)
  }

  function fecharExclusao() {
    if (excluindo) return
    setExcluirAgendamento(null)
    setErroExcluirModal(null)
  }

  async function confirmarExclusao() {
    if (!excluirAgendamento) return

    setExcluindo(true)
    setErroExcluirModal(null)
    try {
      await removerAgendamento(excluirAgendamento.id)
      await refetch()
      setExcluirAgendamento(null)
    } catch (err) {
      setErroExcluirModal(mensagemDeErro(err, "Não foi possível excluir o agendamento."))
    } finally {
      setExcluindo(false)
    }
  }

  const mensagemVazia = intervaloInvalido
    ? "Informe a data inicial e a data final (a final não pode ser anterior à inicial)."
    : termoBusca.trim() && agendamentosPorPeriodo.length > 0
      ? "Nenhum agendamento encontrado para a busca."
      : "Nenhum agendamento encontrado para o período selecionado." +
        (!filtroStatus ? " (agendamentos desmarcados estão ocultos)" : "")

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-foreground">Agendamentos</h1>
          <p className="text-sm text-muted-foreground">
            Consultas e sessões agendadas — {tituloPeriodo}.
          </p>
        </div>
        <Button onClick={() => navigate("/agenda/agendamentos/novo")}>
          <PlusIcon className="size-4" /> Novo agendamento
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant={periodo === "hoje" ? "default" : "outline"}
          onClick={() => setPeriodo("hoje")}
        >
          Hoje
        </Button>
        <Button
          type="button"
          size="sm"
          variant={periodo === "semana" ? "default" : "outline"}
          onClick={() => setPeriodo("semana")}
        >
          Esta semana
        </Button>
        <Button
          type="button"
          size="sm"
          variant={periodo === "personalizado" ? "default" : "outline"}
          onClick={() => setPeriodo("personalizado")}
        >
          Personalizado
        </Button>
        {periodo === "personalizado" && (
          <div className="flex items-center gap-1.5">
            <Input
              type="date"
              aria-label="Data inicial"
              value={intervalo.inicio}
              max={intervalo.fim || undefined}
              onChange={(e) => atualizarIntervalo("inicio", e.target.value)}
              className="h-8 w-36 text-sm"
            />
            <span className="text-sm text-muted-foreground">até</span>
            <Input
              type="date"
              aria-label="Data final"
              value={intervalo.fim}
              min={intervalo.inicio || undefined}
              onChange={(e) => atualizarIntervalo("fim", e.target.value)}
              className="h-8 w-36 text-sm"
            />
          </div>
        )}

        <div className="relative min-w-[12rem] flex-1 sm:max-w-xs">
          <SearchIcon className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={termoBusca}
            onChange={(e) => setTermoBusca(e.target.value)}
            placeholder="Buscar paciente…"
            className="h-8 pl-8 text-sm"
          />
        </div>

        <Select
          className="h-8 text-sm w-44"
          value={filtroStatus}
          onChange={(e) => setFiltroStatus(e.target.value as StatusAgendamento | "")}
        >
          <option value="">Todos os status</option>
          {(Object.entries(STATUS_AGENDAMENTO) as [StatusAgendamento, string][]).map(([val, label]) => (
            <option key={val} value={val}>{label}</option>
          ))}
        </Select>
      </div>

      {erro && (
        <div className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          {erro}
        </div>
      )}

      <div className="overflow-x-auto overflow-y-visible rounded-lg border border-border">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border bg-muted/40 text-left text-xs uppercase tracking-wide text-muted-foreground">
              <th className="px-4 py-2.5 font-medium">Data</th>
              <th className="px-4 py-2.5 font-medium">Horário</th>
              <th className="px-4 py-2.5 font-medium">Paciente</th>
              <th className="hidden px-4 py-2.5 font-medium md:table-cell">Profissional</th>
              <th className="hidden px-4 py-2.5 font-medium lg:table-cell">Sala / Serviço</th>
              <th className="px-4 py-2.5 font-medium">Status</th>
              <th className="px-4 py-2.5 font-medium text-right">Ações</th>
            </tr>
          </thead>
          <tbody>
            {carregando ? (
              Array.from({ length: 5 }).map((_, i) => (
                <tr key={i} className="border-b border-border last:border-0">
                  <td className="px-4 py-3" colSpan={7}>
                    <Skeleton className="h-5 w-full" />
                  </td>
                </tr>
              ))
            ) : agendamentosFiltrados.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-4 py-12 text-center">
                  <CalendarCheckIcon className="mx-auto mb-2 size-8 text-muted-foreground/50" />
                  <p className="text-sm text-muted-foreground">{mensagemVazia}</p>
                </td>
              </tr>
            ) : (
              agendamentosFiltrados.map((agendamento) => (
                <tr
                  key={agendamento.id}
                  className="border-b border-border last:border-0 hover:bg-muted/30"
                >
                  <td className="px-4 py-3 text-muted-foreground">
                    {formatarData(agendamento.data)}
                  </td>
                  <td className="px-4 py-3 text-foreground">
                    {formatarHorario(agendamento.horario_inicio)} –{" "}
                    {formatarHorario(agendamento.horario_fim)}
                  </td>
                  <td className="px-4 py-3">
                    <span className="font-medium text-foreground">{agendamento.paciente_nome}</span>
                  </td>
                  <td className="hidden px-4 py-3 text-muted-foreground md:table-cell">
                    {agendamento.profissional_nome}
                  </td>
                  <td className="hidden px-4 py-3 text-muted-foreground lg:table-cell">
                    {agendamento.sala_nome} · {agendamento.servico_nome}
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex flex-col items-start gap-1">
                      <Badge variant={statusVariant(agendamento.status)}>
                        {agendamento.status_display}
                      </Badge>
                      <ConfirmacaoBadge estado={agendamento.confirmacao} />
                    </div>
                  </td>
                  <td className="relative px-4 py-3 text-right">
                    <AgendamentoAcoesMenu
                      agendamento={agendamento}
                      onVerEditar={abrirEdicao}
                      onStatusRapido={abrirStatusRapido}
                      onTransferir={setTransferAgendamento}
                      onExcluir={podeExcluir ? abrirExclusao : undefined}
                    />
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <Drawer
        open={isDrawerOpen}
        onClose={fecharDrawer}
        title="Editar agendamento"
        description={
          agendamentoSelecionado
            ? `${agendamentoSelecionado.paciente_nome} · ${formatarData(agendamentoSelecionado.data)} ${formatarHorario(agendamentoSelecionado.horario_inicio)}`
            : undefined
        }
      >
        {agendamentoSelecionado && (
          <AgendamentoForm
            key={`edit-${agendamentoSelecionado.id}`}
            modoDrawer
            agendamentoInicial={agendamentoSelecionado}
            onSalvo={aoSalvarDrawer}
            onCancelar={fecharDrawer}
            onTransferir={(ag) => {
              fecharDrawer()
              setTransferAgendamento(ag)
            }}
          />
        )}
      </Drawer>

      <StatusConfirmModal
        open={statusModal != null}
        agendamento={statusModal?.agendamento ?? null}
        novoStatus={statusModal?.novoStatus ?? null}
        salvando={salvandoStatus}
        erroParecer={erroParecerModal}
        erroGeral={erroStatusModal}
        onConfirmar={confirmarStatusRapido}
        onCancelar={fecharStatusModal}
      />

      <ExcluirAgendamentoModal
        open={excluirAgendamento != null}
        agendamento={excluirAgendamento}
        excluindo={excluindo}
        erro={erroExcluirModal}
        onConfirmar={confirmarExclusao}
        onCancelar={fecharExclusao}
      />

      <TransferirAgendamentoModal
        open={transferAgendamento != null}
        agendamento={transferAgendamento}
        onTransferido={async () => {
          setTransferAgendamento(null)
          await refetch()
        }}
        onCancelar={() => setTransferAgendamento(null)}
      />
    </div>
  )
}
