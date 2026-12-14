# Twitch Recorder

Рекордер Twitch для Windows 10 и 11 (x64). Введи ник или ссылку Twitch, нажми «Открыть», затем «Запись». Папка по умолчанию — «Видео\Записи Twitch». Её можно поменять кнопкой «Папка».

Нажми «+», введи ник или ссылку и открой эфир в новой вкладке. Каждый плеер остаётся открытым при переключении, звук фоновых вкладок выключен. Кнопка «×» закрывает вкладку, когда её запись остановлена.

Чтобы записывать несколько эфиров, нажми «Запись» на каждой нужной вкладке. Красная точка отмечает каналы с активной записью. «Стоп» завершает только выбранный канал. У каждого эфира свой MP4.

## Установка

Скачай [установщик для Windows x64](https://github.com/senixor-byte/twitch-recorder/releases/download/v1.1.2/Twitch-Recorder-Setup-x64.exe) или вставь весь блок в PowerShell. Установка идёт для текущего пользователя.

~~~powershell
$release = 'https://github.com/senixor-byte/twitch-recorder/releases/download/v1.1.2'
$name = 'Twitch-Recorder-Setup-x64.exe'
$setup = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString() + '.exe')
try {
    Invoke-WebRequest -UseBasicParsing "$release/$name" -OutFile $setup -ErrorAction Stop
    Invoke-WebRequest -UseBasicParsing "$release/$name.sha256" -OutFile "$setup.sha256" -ErrorAction Stop
    $sha256 = (Get-Content -LiteralPath "$setup.sha256" -Raw).Trim()
    if ((Get-FileHash -LiteralPath $setup -Algorithm SHA256).Hash -ne $sha256) {
        throw 'SHA-256 не совпадает. Установка отменена.'
    }
    $process = Start-Process -FilePath $setup -ArgumentList '/S' -Wait -PassThru -ErrorAction Stop
    if ($process.ExitCode -ne 0) { throw "Ошибка установки: $($process.ExitCode)" }
} finally {
    Remove-Item -LiteralPath $setup, "$setup.sha256" -Force -ErrorAction SilentlyContinue
}
~~~

После установки открой **Twitch Recorder** из меню «Пуск». FFmpeg и Streamlink уже входят в комплект.

Рекордер предпочитает 1080p60 и проверяет варианты из плеера Twitch. Если этот путь недоступен, он открывает эфир напрямую через Streamlink и берёт лучшее доступное качество с приоритетом 1080p60. Выбранный вариант видно рядом с форматом MP4. Размер окна не влияет на запись. FFmpeg копирует видео и звук без перекодирования. Во время записи превью играет без звука и не реагирует на мышь. После остановки управление и прежнее состояние звука возвращаются.

Если Twitch пометил стартовые сегменты как рекламу, рекордер дожидается видео эфира перед записью. После аварийного завершения рядом с записями может остаться промежуточный файл .recording.mp4. Сохрани его, если хочешь восстановить доступные фрагменты.

## Сборка

~~~powershell
npm ci
./scripts/fetch-dependencies.ps1
npm run build:win
~~~

Установщик появится в папке `release`. Скрипт проверяет контрольные суммы архивов [Streamlink 8.6.3](https://github.com/streamlink/windows-builds/releases/tag/8.6.3-1) и [FFmpeg 7.1 Essentials](https://github.com/GyanD/codexffmpeg/releases/tag/7.1). Лицензия FFmpeg поставляется в папке `resources/ffmpeg-notices`. [Исходники FFmpeg 7.1](https://ffmpeg.org/releases/ffmpeg-7.1.tar.xz).
