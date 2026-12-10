# YOYOYO FM — полная установка на WSL2 + Arch Linux

Эта инструкция рассчитана на **новую отдельную установку** в папку `~/yoyoyo-fm`. Она не требует старой папки YOYOYO, её версии, миграций или патчей. Старый проект можно оставить как есть.

В результате будут работать одна главная страница радио, Navidrome, Ollama/Qwen, английский Piper-диктор, погодный сервис и локальный музыкальный плеер с плавным crossfade.

## Что будет установлено

| Сервис | Где работает | Для чего |
|---|---|---|
| `radio` | Docker | Главная страница, очередь, AI-логика и прокси аудио |
| `piper` | Docker | Английский голос `en_GB-alan-medium` |
| `navidrome` | Docker, включается профилем `with-navidrome` | Хранит твою музыкальную библиотеку |
| `ollama` | Arch Linux / WSL, не в Docker | Qwen понимает запросы и подбирает треки по метаданным |
| Open-Meteo | Интернет API | Погода по выбранному городу |

YOYOYO FM **не анализирует аудиофайлы** и не скачивает их ради AI-поиска. Qwen анализирует названия, исполнителей, альбомы, жанры и год. Никакой исполнитель или жанр не задан как любимый или обязательный.

Во время подготовки DJ Speak музыка продолжает звучать на обычной громкости. Когда диктор начинает говорить, музыка плавно опускается до **30% от выбранной громкости**, голос звучит поверх на обычном уровне, после реплики музыка плавно возвращается. Автоматический DJ начинает следующий трек тихо под голосом и продолжает его после реплики.

---

# Часть A. Подготовить WSL2 и Arch Linux

## 1. Проверить WSL2

В Windows открой PowerShell и выполни:

```powershell
wsl --status
wsl -l -v
```

У Arch должен быть VERSION `2`. После этого открой именно дистрибутив **Arch Linux**.

## 2. Включить systemd в WSL

В терминале Arch:

```bash
sudo nano /etc/wsl.conf
```

Добавь:

```ini
[boot]
systemd=true
```

Сохрани: `Ctrl+O`, Enter, `Ctrl+X`.

Теперь закрой Arch. В PowerShell Windows выполни:

```powershell
wsl --shutdown
```

Снова открой Arch и проверь:

```bash
systemctl is-system-running
```

`running` или `degraded` допустимы. Если systemd не запущен, проверь `/etc/wsl.conf` и снова перезапусти WSL.

## 3. Установить Docker, Compose и инструменты

В Arch:

```bash
sudo pacman -Syu
sudo pacman -S --needed base-devel git curl jq unzip nodejs npm docker docker-compose docker-buildx ffmpeg
```

Включи Docker при старте WSL:

```bash
sudo systemctl enable --now docker
sudo usermod -aG docker "$USER"
```

Закрой Arch и открой снова, чтобы применилось членство в группе `docker`. Проверь:

```bash
docker version
docker compose version
node --version
npm --version
```

Если Docker пишет `permission denied`, проверь `groups`. В выводе должна быть группа `docker`. Временно можно применить группу в текущей оболочке командой `newgrp docker`.

---

# Часть B. Установить Ollama и модель

## 4. Установить Ollama

Ollama запускается непосредственно в Arch/WSL, а не в контейнере YOYOYO:

```bash
curl -fsSL https://ollama.com/install.sh | sh
```

Установщик обычно создаёт systemd-службу. Чтобы контейнер YOYOYO мог обращаться к Ollama через Docker host gateway, нужно разрешить ей слушать сетевой интерфейс WSL.

Открой override:

```bash
sudo systemctl edit ollama
```

Вставь:

```ini
[Service]
Environment="OLLAMA_HOST=0.0.0.0:11434"
```

Сохрани, затем:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now ollama
sudo systemctl restart ollama
sudo systemctl status ollama --no-pager
```

Проверь API:

```bash
curl -fsS http://127.0.0.1:11434/api/tags
```

Если systemd-служба `ollama` не создана установщиком, открой отдельный терминал Arch и запусти `OLLAMA_HOST=0.0.0.0:11434 ollama serve`. Этот терминал должен оставаться открытым. Не запускай второй `ollama serve`, если служба уже работает.

`OLLAMA_HOST=0.0.0.0` нужен только для доступа контейнера к WSL-хосту. Не публикуй порт 11434 в Интернет и не настраивай переадресацию порта на роутере.

## 5. Скачать AI-модель

```bash
ollama pull qwen3.5:4b
ollama list
```

YOYOYO использует эту модель для двух задач: понять музыкальное пожелание и подобрать реальные композиции из Navidrome; отдельно — написать короткую реплику английского радиоведущего. Звуковые файлы модель не получает.

Проверить загрузку модели и распределение CPU/GPU можно так:

```bash
ollama ps
```

Если на Windows установлен драйвер NVIDIA с поддержкой WSL2, Ollama может использовать GPU автоматически. В Arch проверь:

```bash
nvidia-smi
```

Если GPU не виден, YOYOYO всё равно может работать на CPU, но ответы модели будут медленнее. Устанавливать Linux kernel-драйвер NVIDIA внутри WSL не нужно — используется драйвер Windows.

---

# Часть C. Подготовить музыкальную библиотеку и Navidrome

## 6. Выбрать, где будет Navidrome

Есть два варианта. Если отдельного Navidrome ещё нет, выбирай **вариант A** — он проще: Navidrome будет запущен вместе с YOYOYO.

### Вариант A — установить Navidrome вместе с YOYOYO FM

Создай папку для музыки в файловой системе Arch/WSL:

```bash
mkdir -p "$HOME/Music"
```

Положи туда свои MP3/FLAC/M4A и другие музыкальные файлы. Если музыка пока на диске Windows, скопируй её в WSL. Пример — замени `WINDOWS_USER` на имя папки пользователя Windows:

```bash
cp -a "/mnt/c/Users/WINDOWS_USER/Music/." "$HOME/Music/"
```

Проверь:

```bash
find "$HOME/Music" -type f | head
```

Лучше хранить библиотеку в `~/Music` внутри Linux-файловой системы WSL, а не непосредственно на `/mnt/c`: сканирование и чтение большого количества файлов обычно работают там стабильнее.

При первом запуске мастер YOYOYO предложит URL Navidrome. Оставь значение:

```text
http://navidrome:4533
```

Именно этот адрес нужно использовать внутри Docker. Мастер включит профиль `with-navidrome`, а Compose поднимет Navidrome автоматически.

При первом запуске Navidrome открой в браузере Windows:

```text
http://localhost:4533
```

Создай первого пользователя-администратора. **Введи тот же логин и пароль, которые указал в мастере YOYOYO.** Так YOYOYO сможет сразу подключиться. Позже при желании можно создать в Navidrome отдельную учётную запись только для радио и повторно выполнить мастер `node scripts/configure.mjs`.

Navidrome подключает `~/Music` внутрь контейнера как `/music` только для чтения; базу и служебные данные хранит отдельно в `navidrome-data/`. Первый проход сканирования библиотеки может занять время. Смотри состояние:

```bash
docker compose logs -f navidrome
```

Navidrome должен иметь возможность читать каталог музыки и писать в каталог своей базы. В проекте его контейнер запускается с UID/GID текущего WSL-пользователя. Если библиотека пуста или контейнер сообщает `permission denied`, смотри раздел «Проблемы» ниже. Это соответствует требованиям официальной Docker-инструкции Navidrome: `/data` должен быть доступен для записи, `/music` — для чтения.

### Вариант B — использовать уже работающий Navidrome

Если Navidrome уже установлен и доступен на WSL-хосте, не включай встроенный профиль. В мастере настройки YOYOYO укажи:

```text
http://host.docker.internal:4533
```

Если Navidrome находится на другом компьютере в локальной сети, укажи его адрес, например:

```text
http://192.168.1.50:4533
```

Если Navidrome в другом Docker Compose проекте, подключи оба проекта к общей Docker-сети и используй DNS-имя сервиса Navidrome, либо опубликуй порт Navidrome на WSL-хосте и укажи `http://host.docker.internal:4533`.

**Не используй `http://localhost:4533` в URL, который вводишь в YOYOYO:** внутри контейнера `localhost` указывает на сам контейнер radio, а не на WSL и не на Navidrome.

---

# Часть D. Установить YOYOYO FM

## Перед новой установкой: освободить порт старой радиостанции

В твоих предыдущих логах старые контейнеры радио назывались `yoyoyo_ya_ne_pridumal_nazvanie_yoyoyo` и `yoyoyo_ya_ne_pridumal_nazvanie_yoyoyo-piper`. Чтобы новый `YOYOYO FM` мог занять порт 8088, останови только эти два старых контейнера (если они ещё запущены):

```bash
docker stop yoyoyo_ya_ne_pridumal_nazvanie_yoyoyo yoyoyo_ya_ne_pridumal_nazvanie_yoyoyo-piper 2>/dev/null || true
```

Это не удаляет контейнеры, `.env`, музыку или Navidrome. **Не останавливай существующий Navidrome**, если собираешься использовать его в новой станции. В мастере настройки для уже работающего Navidrome оставь URL `http://host.docker.internal:4533`. Новый комплект по умолчанию использует именно внешний Navidrome, чтобы не создавать вторую библиотеку.

## 7. Скачать и распаковать архив

Скачай `yoyoyo-fm.zip` из сообщения ChatGPT в папку Downloads Windows. В Arch WSL папка Downloads Windows обычно доступна по пути `/mnt/c/Users/WINDOWS_USER/Downloads`.

Создай рабочую папку и распакуй архив. Пример:

```bash
mkdir -p "$HOME/src"
unzip "/mnt/c/Users/WINDOWS_USER/Downloads/yoyoyo-fm.zip" -d "$HOME/src"
cd "$HOME/src/yoyoyo-fm"
```

Если браузер сохранил файл в Linux-папку `~/Downloads`, используй вместо пути `/mnt/c/...` путь `"$HOME/Downloads/yoyoyo-fm.zip"`.

Убедись, что находишься в корне проекта:

```bash
pwd
ls
```

Ты должен увидеть `docker-compose.yml`, `.env.example`, `setup.sh`, папки `server`, `public`, `piper`, `scripts`, `docs`.

## 8. Настроить Navidrome, Ollama и город

Запусти мастер настройки:

```bash
cp .env.example .env
node scripts/configure.mjs
```

Мастер спросит:

1. **Navidrome URL** — так как у тебя уже работал Navidrome на WSL-хосте, оставь `http://host.docker.internal:4533`. Если вместо него хочешь создать отдельный встроенный Navidrome, введи `http://navidrome:4533`.
2. **Navidrome username** — логин пользователя Navidrome.
3. **Navidrome password** — пароль; при вводе символы не отображаются на экране.
4. **Ollama URL** — оставь `http://host.docker.internal:11434`.
5. **Ollama model** — оставь `qwen3.5:4b`.
6. **Город и страна** — для погоды, например `Moscow` / `Russia` или свой город.
7. **DJ frequency** — `5` означает автоматическую реплику примерно каждые пять треков; `0` выключает автоматические реплики, но ручная кнопка DJ SPEAK остаётся.
8. **Host port** — оставь `8088`, если этот порт свободен.

Если выбран встроенный Navidrome (`http://navidrome:4533`), мастер спросит путь к папке музыки. По умолчанию это `$HOME/Music`. Если выбран внешний Navidrome (в том числе `http://host.docker.internal:4533`), Compose не будет поднимать второй экземпляр Navidrome.

Пароль Navidrome записывается в `.env` в Base64-представлении. Base64 — это не шифрование, поэтому файл `.env` остаётся секретным. Мастер устанавливает права `600`; не отправляй этот файл и не выкладывай его в Интернет.

## 9. Собрать и запустить все службы

Из корня `~/src/yoyoyo-fm` выполни:

```bash
./setup.sh
```

Скрипт:

- проверит Docker, Docker Compose, Node.js и настройки;
- создаст каталоги данных;
- соберёт контейнер YOYOYO radio;
- соберёт Piper и скачает английскую голосовую модель;
- запустит Navidrome, если в мастере был выбран встроенный вариант;
- запустит радиостанцию.

Первая сборка может занять несколько минут, потому что Docker загрузит базовые образы, Node-зависимости и голос Piper `en_GB-alan-medium`.

Проверь контейнеры:

```bash
docker compose ps
```

Должны быть `yoyoyo-fm-radio` и `yoyoyo-fm-piper`. Если используется встроенный Navidrome, дополнительно должен быть `yoyoyo-fm-navidrome`.

Проверь API радио:

```bash
curl -fsS http://localhost:8088/api/health
```

Проверь, что radio-контейнер видит Ollama:

```bash
./scripts/check-ollama.sh container
```

Открой страницу:

```text
http://localhost:8088
```

Нажми **TUNE IN** — браузер разрешает воспроизведение аудио после действия пользователя.

---

# Часть E. Использование каждый день

## 10. Ежедневный запуск

Каждый следующий раз после открытия WSL достаточно:

```bash
cd "$HOME/src/yoyoyo-fm"
./start.sh
```

Скрипт запустит Docker и Ollama, затем поднимет контейнеры YOYOYO. Открой в браузере:

```text
http://localhost:8088
```

Встроенный Navidrome стартует автоматически, если он был выбран в мастере. Если использовался внешний Navidrome, убедись, что он тоже запущен.

## 11. Управление радио

| Действие | Где / команда |
|---|---|
| Включить звук | Кнопка `TUNE IN` на странице |
| Попросить музыку | `REQUEST`, например «хочу мрачный меланхоличный металл» |
| Пропустить трек | Кнопка `SKIP` или `./skip.sh` в корне проекта |
| Вызвать ведущего | Кнопка `DJ SPEAK` |
| Поставить на паузу в своём браузере | Повторно нажать `TUNE IN` |
| Посмотреть статус | `docker compose ps` |
| Посмотреть логи | `docker compose logs -f radio piper navidrome` |
| Остановить YOYOYO | `./stop.sh` |

Команда пропуска трека:

```bash
cd "$HOME/src/yoyoyo-fm"
./skip.sh
```

Во время голосовой реплики пропуск временно отклоняется — дождись конца DJ-сегмента.

## 12. Адреса сервисов и IP контейнеров

Адреса в браузере Windows:

| Сервис | Адрес |
|---|---|
| YOYOYO FM | `http://localhost:8088` |
| Встроенный Navidrome | `http://localhost:4533` |
| Ollama API на WSL | `http://localhost:11434` |
| Piper | Не публикуется наружу; внутри Docker доступен как `http://piper:5000` |

Показать имена контейнеров, состояние и опубликованные порты:

```bash
docker ps --format 'table {{.Names}}\\t{{.Status}}\\t{{.Ports}}'
```

Показать внутренние IP контейнеров проекта:

```bash
cd "$HOME/src/yoyoyo-fm"
RADIO_ID="$(docker compose ps -q radio)"
if [[ -z "$RADIO_ID" ]]; then echo 'Контейнер radio не запущен'; exit 1; fi
NETWORK="$(docker inspect "$RADIO_ID" --format '{{range $name, $cfg := .NetworkSettings.Networks}}{{$name}}{{end}}')"
docker network inspect "$NETWORK" --format '{{range $id, $c := .Containers}}{{printf "%-40s %s\\n" $c.Name $c.IPv4Address}}{{end}}'
```

Внутренние IP динамические и могут измениться после пересоздания контейнера. Для соединения сервисов используй имена `radio`, `piper`, `navidrome`, а не IP.

## 13. Диагностика

В корне проекта:

```bash
./scripts/check-ollama.sh           # проверить Ollama в WSL
./scripts/check-ollama.sh container # проверить Ollama из радио-контейнера
./scripts/check-services.sh        # контейнеры, HTTP health, AI health и логи
./scripts/check-dj.sh              # вызвать DJ Speak и дождаться результата
./scripts/check-weather.sh         # проверить Open-Meteo
npm install                        # установить dev-зависимости для тестов
npm test                            # прогнать автоматические тесты
```

Чтобы собрать последние логи в терминале:

```bash
docker compose logs --since=30m --tail=250 radio piper navidrome
```

Чтобы посмотреть последние логи Ollama:

```bash
sudo journalctl -u ollama --since '30 minutes ago' --no-pager
```

## 14. Как обновить каталог музыки после добавления треков

YOYOYO кэширует только метаданные Navidrome в `data/music-catalog.json`. При запросе не скачиваются и не анализируются музыкальные файлы. После того как Navidrome просканировал новые композиции, обнови metadata-кэш:

```bash
rm -f data/music-catalog.json
```

Следующий запрос REQUEST заново получит каталог. Саму базу Navidrome и музыкальные файлы эта команда не затрагивает.

Чтобы заставить Navidrome просканировать библиотеку, открой его веб-интерфейс и инициируй Library Scan либо посмотри CLI/логи Navidrome. Смотри [официальный Navidrome CLI](https://www.navidrome.org/docs/usage/admin/cli/).

---

# Часть F. Остановка, данные и устранение проблем

## 15. Корректная остановка

```bash
cd "$HOME/src/yoyoyo-fm"
./stop.sh
```

Команда останавливает контейнеры и Compose-сеть, но **не удаляет** `.env`, музыку, базу Navidrome, кэш метаданных или подготовленные реплики. Не добавляй `-v` к `docker compose down`, если не хочешь удалить Docker volumes (проект в основном использует bind mounts, но `-v` всё равно не нужен для обычной остановки).

## 16. Частые проблемы

### `docker: permission denied`

Проверь `groups`. Если группы `docker` нет, выполни `sudo usermod -aG docker "$USER"`, полностью закрой Arch и открой его заново.

### Navidrome показывает пустую библиотеку

Проверь, что файлы действительно есть в `MUSIC_PATH`, что этот путь совпадает с `.env`, и что UID/GID из `.env` имеют чтение каталога:

```bash
ls -la "$HOME/Music" | head
docker compose logs --tail=120 navidrome
id -u
id -g
```

Встроенный Navidrome запускается с теми же UID/GID, что и WSL-пользователь, и требует read/write для `navidrome-data` и read для музыкальной папки. Не применяй `chmod -R 777` ко всей домашней папке.

### Navidrome работает в браузере, но YOYOYO не подключается

В `.env` используй правильный адрес внутри Docker:

- встроенный Navidrome: `http://navidrome:4533`;
- Navidrome на WSL-хосте: `http://host.docker.internal:4533`.

После правки `.env`:

```bash
docker compose up -d --force-recreate radio
```

### Ollama доступна в WSL, но недоступна из контейнера

Проверь override `OLLAMA_HOST=0.0.0.0:11434`:

```bash
sudo systemctl cat ollama
sudo systemctl restart ollama
curl -fsS http://127.0.0.1:11434/api/tags
./scripts/check-ollama.sh container
```

В `.env` `OLLAMA_BASE_URL` для Ollama внутри Arch/WSL должна быть `http://host.docker.internal:11434`.

### `model not found`

```bash
ollama pull qwen3.5:4b
ollama list
./scripts/check-ollama.sh
```

Проверь, что `OLLAMA_MODEL` в `.env` совпадает с именем `ollama list`.

### DJ говорит по-русски или музыка исчезает под голосом

В текущем комплекте голос Piper установлен на `en_GB-alan-medium`. В `.env` должны быть:

```dotenv
DJ_LANGUAGE=en
PIPER_VOICE=en_GB-alan-medium
DJ_MUSIC_DUCK=0.30
DJ_DUCK_FADE_MS=650
```

Синтез речи идёт в контейнере `piper`. Музыкальная дорожка должна оставаться активной на 30% от master volume; если это не так, собери диагностические данные:

```bash
./scripts/check-dj.sh
docker compose logs --since=20m --tail=200 radio piper
```

### DJ Speak долго готовится

Во время подготовки музыка должна продолжать играть на полной громкости. После готовности WAV музыка плавно опускается до 30%, голос начинает звучать, и затем музыка возвращается. Проверь:

```bash
./scripts/check-ollama.sh container
docker compose logs --tail=160 radio piper
```

Если генерация на CPU слишком медленная, закрой тяжёлые программы в Windows/WSL, проверь `ollama ps` или используй более лёгкую модель, если она есть в Ollama и указана в `.env`.

### Погода не отображается

Проверь написание `WEATHER_CITY` и `WEATHER_COUNTRY`, а затем:

```bash
./scripts/check-weather.sh
docker compose logs --tail=80 radio
```

Погода не влияет на музыкальный эфир и DJ может работать без неё.

### Порт 8088 или 4533 занят

Посмотри слушающие процессы:

```bash
sudo ss -ltnp | grep -E ':8088|:4533'
```

Можно изменить `HOST_PORT` в `.env`, например `8090`, и пересоздать radio:

```bash
docker compose up -d --build --force-recreate radio
```

Внутренний порт приложения остаётся 8088. Для Navidrome изменить host port нужно в `docker-compose.yml`, если 4533 занят.

---

# Архитектурные ограничения

- Это self-hosted радиостраница, а не публичная система вещания с одним центральным Icecast-потоком. Каждый браузер воспроизводит один общий трек и временную шкалу отдельно.
- Crossfade между треками и музыка под голосом сводятся браузерным плеером с двумя музыкальными deck'ами и отдельным voice deck.
- Для внешних устройств, VLC или аппаратных интернет-радио потребуется отдельный server-side broadcast encoder; в этот комплект он намеренно не входит.
- AI делает выводы по музыкальным метаданным и собственным знаниям Qwen. Он не слушает песни. Качество зависит от названий, исполнителей и заполненности genre-тегов в Navidrome.
- Веб-интерфейс рассчитан на локальное использование. Не публикуй порты 8088/4533 в открытый Интернет без VPN или reverse proxy с аутентификацией.

## Официальные руководства

- [Navidrome — Docker installation](https://www.navidrome.org/docs/installation/docker/)
- [Navidrome — configuration options](https://www.navidrome.org/docs/usage/configuration-options/)
- [Navidrome — CLI и пользователи](https://www.navidrome.org/docs/usage/admin/cli/)
- [Ollama — установка Linux](https://github.com/ollama/ollama/blob/main/docs/linux.mdx)
- [Ollama — настройки сервера](https://github.com/ollama/ollama/blob/main/docs/faq.mdx)
- [Piper TTS — HTTP API](https://github.com/OHF-Voice/piper1-gpl/blob/main/docs/API_HTTP.md)
- [Piper — en_GB-alan-medium](https://huggingface.co/rhasspy/piper-voices/tree/main/en/en_GB/alan/medium)
- [Open-Meteo API](https://open-meteo.com/en/docs)
