# E-mails transacionais (Resend)

Infraestrutura da Etapa 6 para o ciclo de vida da organização. Não há newsletter,
campanhas ou envio de marketing.

## Arquitetura

- `packages/notifications/emails/layouts`: os oito layouts React Email, com
  componentes compartilhados em `emails/components` e `base.layout.tsx`.
- `src/templates/email-template.registry.ts`: registry fechado
  `chave → componente + schema Zod + assunto + campos sensíveis`. O serviço não
  aceita HTML arbitrário.
- `src/services/email.service.ts`: enqueue, claim da fila, retry/backoff e
  histórico. `NotificationDispatcher` traduz eventos de domínio e monta os dados.
- `src/providers/resend.provider.ts`: único ponto que usa o SDK `resend`.
- `apps/worker`: consome a fila a cada `EMAIL_POLL_INTERVAL_MS` (default 5 s).
- `apps/api`: enfileira nos eventos de domínio e recebe o webhook Resend em
  `POST /v1/notifications/webhooks/resend`.

A fila é a tabela Postgres `email_delivery` (outbox), não um segundo broker.
Sempre que possível o insert acontece na mesma transação do fato de domínio.
O claim usa `FOR UPDATE SKIP LOCKED`, com recuperação de linhas `processing`
órfãs após 15 minutos. O envio ocorre fora da transação. Falha de e-mail nunca
reverte contratação, convite, onboarding ou webhook.

### Templates e eventos

| Chave                     | Evento atual                                                                       |
| ------------------------- | ---------------------------------------------------------------------------------- |
| `organization-invitation` | Convite criado pelo admin ou pelo owner/admin da organização                       |
| `onboarding-completed`    | Transição efetiva `pending → completed`                                            |
| `subscription-activated`  | Assinatura confirmada `active`/`trialing`, inclusive após retry                    |
| `payment-failed`          | `invoice.payment_failed` / `payment_intent.payment_failed` já processados          |
| `subscription-cancelled`  | `subscription.canceled` sincronizado do provedor                                   |
| `payment-action-required` | `payment_intent.requires_action` sincronizado; a autenticação continua no Verifier |
| `plan-changed`            | Layout/contrato prontos; troca de plano pós-contratação ainda não existe           |
| `account-activation`      | Layout/contrato prontos; signup e verificação Better Auth seguem desabilitados     |

Os dois últimos eventos não são disparados artificialmente: o produto ainda não
tem um fato de domínio que os torne verdadeiros. `plan-changed` nunca deve ser
ligado a uma simples substituição de atribuição.

## Configuração local

Copie `.env.example` e preencha:

```dotenv
RESEND_API_KEY=re_...
EMAIL_FROM=Comprova <transacional@seu-dominio.com>
EMAIL_REPLY_TO=suporte@seu-dominio.com
EMAIL_APP_BASE_URL=http://localhost:5174
EMAIL_PAYLOAD_ENCRYPTION_KEY=<openssl rand -hex 32>
RESEND_WEBHOOK_SECRET=whsec_...
```

Aplique as migrations (`0104_email_notifications.sql`) e suba API **e worker**.
Sem `RESEND_API_KEY`, `EMAIL_FROM` e `EMAIL_PAYLOAD_ENCRYPTION_KEY`, o worker
registra `EMAIL_CONFIG_MISSING` e não processa a fila. A chave de criptografia é
dedicada; não reutilize `API_KEY_PEPPER` ou `INVITE_TOKEN_PEPPER`.

Links com token ficam apenas em `sensitive_payload_enc` (AES-256-GCM). O `payload`
JSON guarda dados de apresentação. Tokens não entram em logs.

## Domínio, remetente e DNS

1. Adicione e verifique o domínio no Resend.
2. Publique o **SPF** indicado pelo painel (normalmente um TXT incluindo o
   provedor) e os registros **DKIM** fornecidos para o domínio/subdomínio de
   envio. Não copie valores de outro provedor.
3. Defina `EMAIL_FROM` com um endereço desse domínio verificado.
4. Configure **DMARC** no domínio organizacional após validar SPF/DKIM. Exemplo
   inicial de política, a ser revisado pela operação:
   `_dmarc.seu-dominio.com TXT "v=DMARC1; p=quarantine; rua=mailto:dmarc@seu-dominio.com"`.
   Depois de acompanhar os relatórios, avalie `p=reject`.
5. Configure o webhook no Resend para
   `https://<api>/v1/notifications/webhooks/resend`, com eventos `email.sent`,
   `email.delivered`, `email.bounced`, `email.complained` e `email.failed`.
   Copie o segredo `whsec_...` para `RESEND_WEBHOOK_SECRET`.

A rota valida Svix (`svix-id`, `svix-timestamp`, `svix-signature`) sobre o raw
body, com tolerância de 5 minutos. Reentregas são deduplicadas por
`(provider_name, provider_event_id)`.

## Preview e testes

```bash
pnpm --filter @comprova/notifications email:dev     # preview local, porta 3010
pnpm --filter @comprova/notifications email:export  # HTML estático
```

O preview usa apenas os dados de exemplo dos layouts e não faz envio real.
Testes de registry, templates, criptografia, assinatura, fila e integração usam
mocks de provider; nenhum teste chama o Resend.

## Pendências externas

- O Verifier ainda precisa consumir `?invitation=<token>` na URL pública e levar
  o usuário ao aceite autenticado. O backend de aceite já existe.
- Upgrade/downgrade pós-contratação e verificação de conta dependem de decisão/
  implementação de produto antes de ativar `plan-changed` e `account-activation`.
- Configure domínio, DNS e webhook de produção no painel Resend; isso não é
  automatizado pelo repositório.
