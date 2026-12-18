# Acrescenta o status CANCELADO ao Agendamento.
#
# Só muda o ``choices`` (validação em Python): não há SQL, não reescreve linhas
# nem trava a tabela. O ``max_length=14`` já comporta "CANCELADO".
#
# Atenção: o valor "CANCELADO" já existiu antes da 0005, que o renomeou para
# DESMARCADO. Aqui ele volta com outro significado ("como se tivesse sido
# excluído", nunca gera produção) e nenhum dado antigo é convertido.
# O reverse desta migração não converte linhas CANCELADO (seria perder a
# diferença para DESMARCADO). Não reverta abaixo da 0005: o reverse dela
# transforma todo DESMARCADO em CANCELADO, misturando os dois significados.
#
# Escrita à mão (e não via ``makemigrations``) para conter só esta mudança: o
# ``makemigrations`` também incluiria ajustes de ``limit_choices_to`` dos campos
# ``profissional`` que estão pendentes no modelo e não fazem parte desta tarefa.
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("clinica", "0011_agendamento_atendimento_finalizado_em_and_more"),
    ]

    operations = [
        migrations.AlterField(
            model_name="agendamento",
            name="status",
            field=models.CharField(
                choices=[
                    ("AGENDADO", "Agendado"),
                    ("PRE_CONFIRMADO", "Pré-confirmado"),
                    ("CONFIRMADO", "Confirmado"),
                    ("EM_ATENDIMENTO", "Em atendimento"),
                    ("ATENDIDO", "Atendido"),
                    ("FALTA", "Falta"),
                    ("DESMARCADO", "Desmarcado"),
                    ("CANCELADO", "Cancelado"),
                ],
                db_index=True,
                default="AGENDADO",
                max_length=14,
                verbose_name="status",
            ),
        ),
    ]
