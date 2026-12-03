@echo off
REM ============================================================
REM  ALBRUS - Tailscale ile uzaktan erisim (SADECE sunucu)
REM  Tailscale kendisi Windows servisi olarak acilista baslar;
REM  burada yalnizca Albrus sunucusunu calistiriyoruz.
REM  Cift tiklayarak calistir. Bu pencereyi KAPATMA.
REM ============================================================
title ALBRUS Sunucu (Tailscale)
cd /d "%~dp0"

REM Gercek veritabani (masaustu uygulamasiyla AYNI dosya)
set "DB_PATH=%APPDATA%\albrus-firma\albrus.db"
REM Kalici gizli anahtar (.sunucu-gizli dosyasindan)
set /p ALBRUS_SECRET=<.sunucu-gizli
set PORT=4000

echo ============================================================
echo  ALBRUS Sunucu calisiyor  (Tailscale uzerinden erisim)
echo.
echo  Telefonda tarayiciya yaz:   http://albrus-pc:4000
echo  (veya:  http://100.74.145.90:4000 )
echo  Giris:  admin / admin
echo.
echo  NOT: Telefonda veri GIRERKEN masaustu uygulamasini KAPAT.
echo       Ayni anda ikisinden yazmak veri kaybina yol acabilir.
echo       Goruntuleme her zaman serbest.
echo.
echo  Bu pencereyi KAPATMA (sunucu durur).
echo ============================================================
echo.

node server.js
pause
