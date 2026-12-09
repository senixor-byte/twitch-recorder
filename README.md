# Twitch Recorder

Рекордер Twitch для Windows 10 и 11 (x64). Открой эфир по нику или ссылке и нажми **Запись**. Пока идёт захват, звук эфира пишется в файл, а колонки молчат. Папку для записи можно выбрать в приложении. По умолчанию это «Видео\Twitch Recorder».

## Установка через PowerShell

~~~powershell
$release = 'https://github.com/senixor-byte/twitch-recorder/releases/latest/download'
$install = Join-Path $env:LOCALAPPDATA 'Programs\Twitch Recorder'
$zip = Join-Path $env:TEMP 'Twitch-Recorder-win-x64.zip'
$hashFile = "$zip.sha256"
Invoke-WebRequest "$release/Twitch-Recorder-win-x64.zip" -OutFile $zip -ErrorAction Stop
Invoke-WebRequest "$release/Twitch-Recorder-win-x64.zip.sha256" -OutFile $hashFile -ErrorAction Stop
if ((Get-FileHash $zip -Algorithm SHA256).Hash -ne (Get-Content $hashFile -Raw).Trim()) {
    throw 'Контрольная сумма архива не совпала.'
}
Expand-Archive -LiteralPath $zip -DestinationPath $install -Force -ErrorAction Stop
Start-Process -FilePath (Join-Path $install 'Twitch Recorder.exe')
~~~

Для MP4 установи FFmpeg и перезапусти рекордер. Если FFmpeg недоступен, приложение сохранит исходный WebM со звуком.

~~~powershell
winget install --id Gyan.FFmpeg --exact
~~~

Лёгкий режим ограничивает захват 720p и 30 кадрами в секунду. Галочку можно снять перед записью. Размер записанного кадра зависит от размера плеера.

## Сборка из исходников

~~~powershell
npm ci
npm run build:win
~~~

Исполняемый файл находится в папке «release\win-unpacked». Для запуска нужны соседние файлы из этой папки.
