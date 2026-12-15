# Publicação automática do Apps Script

Depois desta configuração (feita **uma só vez**, no computador), cada alteração a
`apps-script/src/` que seja fundida em `main` é publicada sozinha na implementação
existente do Web App. O URL não muda e deixas de colar código no editor.

A Action está em `.github/workflows/apps-script.yml`: faz `clasp push` e
`clasp redeploy` sobre a implementação que indicares (nunca cria uma nova).
Nada sensível fica no repositório; as três credenciais ficam em **segredos
cifrados do GitHub**.

> **Daqui para a frente o repositório é a fonte de verdade.** Não edites o código
> no editor web do Apps Script: a próxima publicação sobrepõe-no sem avisar.
> As **Propriedades do script** (`APP_KEY`, token do Notion) não são tocadas.

Sistema: Windows 10/11. Demora cerca de 10 minutos.

## 1. Instalar o Node.js

1. Abre <https://nodejs.org> e descarrega a versão **LTS** (20 ou mais recente).
2. Instala com as opções por omissão.
3. Abre o **PowerShell** (menu Iniciar → escreve `PowerShell`) e confirma:
   ```
   node -v
   ```
   Deve aparecer `v20...` ou superior. Se o `npm` for bloqueado com um erro de
   «execução de scripts desativada», corre uma vez
   `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` e responde `S`.

## 2. Instalar o clasp

No PowerShell:

```
npm install -g @google/clasp@3.4.1
```

## 3. Ligar a Google Apps Script API

Abre <https://script.google.com/home/usersettings> (com a conta Google do
script) e liga **Google Apps Script API**.

## 4. Autorizar o clasp

No PowerShell:

```
clasp login
```

Abre-se o browser: escolhe a **mesma conta Google que é dona do script** e
aceita as permissões. No fim aparece «Authorization successful».

O clasp grava as credenciais em `C:\Users\<o teu utilizador>\.clasprc.json`.
Para copiar o conteúdo para a área de transferência (sem o mostrar no ecrã):

```
Get-Content $HOME\.clasprc.json -Raw | Set-Clipboard
```

## 5. Reunir os dois IDs

- **ID do script:** no editor do Apps Script, painel esquerdo → ⚙️
  **Definições do projeto** → secção **IDs** → *ID do script*.
- **ID da implementação** (a que serve a app, a mesma que tem o URL em uso):
  no editor, **Implementar** → **Gerir implementações** → escolhe a implementação
  **Aplicação Web** ativa; o *ID da implementação* aparece na janela (começa por
  `AKfycb...`). **Não é** o URL completo.

  Confirma que é a certa: o URL da app tem de conter esse mesmo ID
  (`.../macros/s/<ID>/exec`).

## 6. Criar os segredos no GitHub

1. Abre <https://github.com/pedromfg88/compras/settings/secrets/actions>.
2. **New repository secret** (três vezes):

   | Nome                        | Valor                                             |
   |-----------------------------|---------------------------------------------------|
   | `CLASPRC_JSON`              | o conteúdo copiado no passo 4 (Ctrl+V)            |
   | `APPS_SCRIPT_ID`            | o ID do script                                    |
   | `APPS_SCRIPT_DEPLOYMENT_ID` | o ID da implementação (`AKfycb...`)               |

3. Depois de guardar, apaga o conteúdo da área de transferência (copia qualquer
   outro texto) e **não** colles o `.clasprc.json` em lado nenhum, conversas incluídas.

## 7. Publicar já a alteração do PR 9

1. Funde o PR que traz esta Action.
2. Abre <https://github.com/pedromfg88/compras/actions/workflows/apps-script.yml>.
3. **Run workflow** → ramo `main` → **Run workflow**.
4. Espera pelo visto verde (cerca de 1 minuto). Se falhar, abre a execução e
   envia-me o erro (os segredos nunca aparecem nos registos).

A partir daí, cada PR que altere `apps-script/src/` publica sozinho ao ser fundido.
PRs que só mexem em `index.html` não disparam a Action.

## Manutenção

- O `clasp login` só deixa de funcionar se revogares o acesso em
  <https://myaccount.google.com/permissions> ou mudares a palavra-passe da conta
  Google. Nesse caso repete os passos 4 e 6 (só o segredo `CLASPRC_JSON`).
- Para republicar à mão sem alterar código: **Run workflow**, como no passo 7.
- Se o `verificar-segredos.sh` detetar algo no código, a Action pára antes de enviar.
