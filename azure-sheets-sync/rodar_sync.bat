@echo off
REM rodar_sync.bat  (MODO OFFLINE -- nao conecta no Azure, nao pede token)
REM
REM Como usar:
REM   1) Duplo clique: le o arquivo definido em config.json -> origem.arquivoOffline
REM      (por padrao sync-planilha-LIVRE.json, na mesma pasta deste .bat).
REM   2) Ou ARRASTE um arquivo .json em cima deste .bat para usar aquele arquivo.
REM
REM Para consultar o Azure de verdade, use o rodar_sync_online.bat.

setlocal
cd /d "%~dp0"

echo Lembrete: feche a planilha no Excel antes de continuar, senao o
echo Windows trava o arquivo pra escrita.
echo.
pause

if "%~1"=="" (
    node sync.js --offline
) else (
    node sync.js --offline "%~1"
)

if errorlevel 1 (
    echo.
    echo ============================================
    echo O comando falhou. Veja a mensagem de ERRO acima.
)

echo.
echo ============================================
echo Pressione qualquer tecla para fechar esta janela...
pause >nul
