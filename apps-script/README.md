# Backend (Google Apps Script)

Código do Web App que a PWA usa para sincronizar a lista, guardar fotos no Drive
e importar do Notion. O código vive em `src/` e é sincronizado com o projeto em
script.google.com através do [clasp](https://github.com/google/clasp) (testado com a 3.4.1).

> **O repositório é público** (serve o GitHub Pages). Nada de chaves no código:
> `APP_KEY`, token do Notion e IDs sensíveis ficam em **Propriedades do script**
> (`PropertiesService.getScriptProperties()`). Corre `./verificar-segredos.sh`
> antes de cada commit.

> **Publicação automática:** ver [PUBLICACAO-AUTOMATICA.md](PUBLICACAO-AUTOMATICA.md).
> Depois de configurada, `clasp push`/`redeploy` à mão deixam de ser necessários.

## Estrutura

```
apps-script/
├── .clasp.json.example   modelo; a cópia real (.clasp.json) não vai para o git
├── .claspignore          ficheiros que o clasp não envia
├── verificar-segredos.sh procura tokens escritos no código
└── src/                  código do script (.js/.gs + appsscript.json)
```

## Exportar o script atual (uma vez)

### Opção A — clasp (recomendada)

1. Instalar Node.js 20+ e o clasp: `npm install -g @google/clasp`
2. Ativar a API: abrir <https://script.google.com/home/usersettings> e ligar
   **Google Apps Script API**.
3. `clasp login` (abre o browser; as credenciais ficam em `~/.clasprc.json`).
4. Obter o **ID do script**: no editor do Apps Script, menu lateral esquerdo →
   ⚙️ **Definições do projeto** → **IDs** → *ID do script*.
5. Na pasta `apps-script/` do repositório:
   ```
   clasp clone <ID_DO_SCRIPT> --rootDir src
   ```
   Isto cria `.clasp.json` e descarrega os ficheiros para `src/`.
6. Passar os segredos para Propriedades do script (ver abaixo) e correr
   `./verificar-segredos.sh`. Só depois fazer commit de `src/`.

### Opção B — manual (sem instalar nada)

No editor, copiar o conteúdo de cada ficheiro para `src/<nome>.js` e o manifesto
para `src/appsscript.json` (para o ver: ⚙️ **Definições do projeto** → marcar
**Mostrar ficheiro de manifesto "appsscript.json" no editor**). Funciona, mas
fica sem `push`/`pull` e é fácil esquecer um ficheiro.

## Segredos → Propriedades do script

No editor: ⚙️ **Definições do projeto** → **Propriedades do script** →
**Adicionar propriedade do script**. No código:

```js
const PROPS = PropertiesService.getScriptProperties();
const APP_KEY = PROPS.getProperty('APP_KEY');
const NOTION_TOKEN = PROPS.getProperty('NOTION_TOKEN');
```

## Fluxo de trabalho

```
clasp pull          # trazer alterações feitas no editor web
clasp push          # enviar alterações locais (substitui o código remoto!)
clasp deployments   # listar implementações e os respetivos IDs
clasp redeploy <ID_DA_IMPLEMENTAÇÃO> -d "descrição"
```

**Não usar `clasp deploy` para publicar alterações.** Cria uma implementação
nova com um URL novo, e os dispositivos (Pedro e Edite) continuam apontados ao
antigo. `clasp redeploy` com o ID da implementação existente mantém o URL.

Editar sempre de um só lado: ou no editor web, ou localmente. `clasp push`
sobrepõe o que estiver no servidor sem perguntar.

## Contrato com a PWA

Todos os pedidos são `POST` com `Content-Type: text/plain` (evita o preflight
CORS) e corpo JSON `{ key, action, ...payload }`. A resposta tem de ser JSON com
`ok: true`, ou `ok: false` + `error`.

| action        | payload                          | resposta esperada                                      |
|---------------|----------------------------------|--------------------------------------------------------|
| `sync`        | `sinceRev`, `ops[]`              | `rev`, `items[]`, `full?`, `categorias?`, `settings{importDone}` |
| `uploadImage` | `b64`, `mime`, `name`            | `fileId`                                               |
| `getImages`   | `ids[]` (lotes de 10)            | `images[]` com `id`, `b64`, `mime` ou `error`          |
| `importNotion`| `phase` (`items`/`precos`), `cursor` | `stats{criados,atualizados,fotos,precos,removidos}`, `next` (recusa se `importDone`) |
| `setImportDone`| `done` (true/false), `by` | `settings{importDone,importDoneAt,importDoneBy}` |

Operações em `ops[]` (a mesma lógica corre no cliente, `applyOp` em `index.html`):

- `{ t:'upsert', id, f:{campo:valor}, ts, by }` — last-write-wins por campo, comparando `ts` com `_ts[campo]`.
- `{ t:'price', id, v, pid, ts, by }` — acrescenta a `precos[]` se `pid` ainda não existir (idempotente).

Se mudares esta lógica num lado, muda no outro.
