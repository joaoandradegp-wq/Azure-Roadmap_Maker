@echo off

setlocal enabledelayedexpansion

cd /d "%~dp0"

:MENU
echo ============================================
echo   Azure Roadmap Maker
echo ============================================
echo.
echo   1 - Online  ^(busca os work items no Azure DevOps com o PAT^)
echo   2 - Offline ^(le o arquivo data\workitems-PRODUTO.json^)
echo.
set "MODO="
set /p MODO="Escolha 1 ou 2 e aperte Enter: "

if "!MODO!"=="1" goto PRODUTO
if "!MODO!"=="2" goto PRODUTO
echo.
echo Opcao invalida. Digite 1 ou 2.
echo.
goto MENU

:PRODUTO
echo.
echo   Produto:
echo   1 - LIVRE
echo   2 - FLEET
echo   3 - RAC
echo.
set "PROD="
set "OPPROD="
set /p OPPROD="Escolha 1, 2 ou 3 e aperte Enter: "
if "!OPPROD!"=="1" set "PROD=LIVRE"
if "!OPPROD!"=="2" set "PROD=FLEET"
if "!OPPROD!"=="3" set "PROD=RAC"
if "!PROD!"=="" (
    echo.
    echo Opcao invalida. Digite 1, 2 ou 3.
    goto PRODUTO
)

:TEMPLATE
echo.
echo   Template do PowerPoint:
echo   1 - Atual
echo   2 - Novo ^(template_douglas^)
echo.
set "TPL="
set /p TPL="Escolha 1 ou 2 e aperte Enter: "
if not "!TPL!"=="1" if not "!TPL!"=="2" (
    echo.
    echo Opcao invalida. Digite 1 ou 2.
    goto TEMPLATE
)
if "!MODO!"=="1" goto ONLINE
goto OFFLINE

:OFFLINE
echo.
echo Modo OFFLINE: nao usa PAT nem acessa o Azure DevOps.
echo Confira se o arquivo workitems-!PROD!.json esta na pasta data.
echo.
node azure.js --offline --produto=!PROD! --template=!TPL!
goto FIM

:ONLINE
if "%AZURE_DEVOPS_PAT%"=="" (
    echo Variavel AZURE_DEVOPS_PAT nao encontrada.
    echo.
    set /p PAT_INPUT="Cole aqui o seu Personal Access Token do Azure DevOps e aperte Enter: "
    setx AZURE_DEVOPS_PAT "!PAT_INPUT!" >nul
    set "AZURE_DEVOPS_PAT=!PAT_INPUT!"
    echo.
    echo Token salvo. Da proxima vez nao vai precisar colar de novo.
    echo ^(Se o Azure disser que o token venceu, so rodar este .bat de novo que ele pede um novo^)
    echo.
)

node azure.js --produto=!PROD! --template=!TPL!

if errorlevel 1 (
    echo.
    echo ============================================
    echo O comando falhou ^(veja o erro acima -- provavelmente o token venceu^).
    set /p RETRY="Quer colar um token novo e tentar de novo agora? (S/N): "
    if /i "!RETRY!"=="S" (
        set /p PAT_INPUT="Cole o novo Personal Access Token e aperte Enter: "
        setx AZURE_DEVOPS_PAT "!PAT_INPUT!" >nul
        set "AZURE_DEVOPS_PAT=!PAT_INPUT!"
        echo.
        echo Tentando de novo...
        echo.
        node azure.js --produto=!PROD! --template=!TPL!
    )
)

:FIM
echo.
echo ============================================
echo Pressione qualquer tecla para fechar esta janela...
pause >nul
