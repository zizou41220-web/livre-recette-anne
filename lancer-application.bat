@echo off
title Livre de recettes d'Anne
echo ========================================================
echo   Lancement du Livre de recettes d'Anne...
echo ========================================================
echo.

REM Verifier si le port 8080 est deja utilise avant de demarrer
netstat -ano | findstr /R /C:":8080 .*LISTENING" >nul 2>&1
if %ERRORLEVEL%==0 (
    echo [INFO] Un serveur ecoute deja sur le port 8080.
    echo Ouverture de http://localhost:8080 dans votre navigateur...
    start "" http://localhost:8080
    echo.
    echo Si ce n'est pas le Livre de recettes d'Anne, fermez l'application qui utilise le port 8080 puis relancez.
    pause
    exit /b 0
)

echo Ouverture du navigateur dans 2 secondes sur http://localhost:8080 ...
echo Appuyez sur Ctrl+C ou fermez cette fenetre pour arreter proprement le serveur.
echo.

REM Ouverture differee du navigateur sans bloquer le demarrage du serveur
start "" /b cmd /c "timeout /t 2 /nobreak >nul && start http://localhost:8080"

REM Lancer le serveur au premier plan pour eviter tout processus PowerShell orphelin
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0server.ps1"
if errorlevel 1 (
    echo.
    echo [ERREUR] Le serveur local s'est arrete de maniere inattendue.
    pause
)
