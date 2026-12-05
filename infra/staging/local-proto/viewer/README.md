# Пассивный viewer синтетического снимка

Локальный прототип I1b: увидеть **что** сообщил синтетический источник и **когда** он это наблюдал. Это не панель действующего стенда. Единственная кнопка заново читает готовый снимок; она не запрашивает новое измерение. [Типы, размеры, TTL, поколения и состояния](SNAPSHOT_CONTRACT.md).

## Запуск и проверка

Из каталога `infra/staging/local-proto/`, Node 22.13+; установка пакетов не нужна. Пример для shell с потоковым pipe (в Windows подходит cmd.exe):

```sh
node tests/viewer/fixture-publisher.mjs | node --permission --allow-fs-read=viewer viewer/server.mjs
```

Открыть **напечатанный** адрес. Listener выбирает свободный порт на `127.0.0.1`; фиксированного порта или аргумента host/path нет. Для завершения остановить pipeline. EOF у publisher делает данные UNKNOWN, но само по себе не выключает viewer. У CLI с новым pipe начинается новая изолированная сессия; не подавать на stdin файлы или вывод реального стенда.

```sh
node --test tests/viewer/snapshot.test.mjs tests/viewer/polling.test.mjs tests/viewer/http.test.mjs
node tests/viewer/browser-smoke.mjs "<absolute path to installed Chromium or Edge>"
```

[Издатель](../tests/viewer/fixture-publisher.mjs) пишет записи в одну сторону. [Приёмник](feed.mjs) ограничивает размер ещё до разбора. [Регистр](snapshot.mjs) хранит одну запись, отсеивает старые поколения и отделяет статус сервиса от свежести. [HTTP](server.mjs) получает только функцию чтения. [Контроллер опроса](polling.mjs) не зависит от DOM; [клиент](viewer.mjs) использует только same-origin GET без credentials и redirects. Данные не сохраняются в браузере.

[O1](../tests/viewer/polling.test.mjs) использует виртуальные часы, счётчик одновременных таймеров/запросов и управляемое завершение чтения. [O2](../tests/viewer/snapshot.test.mjs) проверяет в том числе запоздавшую публикацию после invalidation и новый экземпляр источника. [HTTP-тесты](../tests/viewer/http.test.mjs) сверяют байты ресурсов, поколения и эффекты на отдельной калиброванной synthetic-цели. [Браузерный smoke](../tests/viewer/browser-smoke.mjs) использует новый временный профиль, открывает только fixture/пустую вкладку и проверяет настоящий DOM, старение и visibility. Если браузера нет — этот контроль NOT_RUN, не статический PASS.

## Граница чтения

- Только точный `GET /api/snapshot` и пять фиксированных ресурсов интерфейса. Запрещены query, тело GET, произвольные пути и листинг. Статика заранее загружается из этого каталога, не из request path.
- На обычных маршрутах Host ровно `127.0.0.1:<фактический порт>`. Если Origin передан, он один и точно совпадает с HTTP origin этого listener. CORS-разрешений нет; forwarded headers не расширяют допуск. Host и loopback **не удостоверяют оператора**. Здесь вообще нет операторского маршрута.
- Снимок ≤1024 байт; каждый статический ресурс ≤16 KiB, прикладные отказы — фиксированный короткий текст. Нет API логов, raw inspect, значений конфигурации, произвольных строк, SQL, shell, сетевых probes или Docker executor. В stdout сервера только адрес запуска; отказ виден по HTTP статусу. Это **не** durable audit или реализация retention/rotation.
- Фикстура не получает полномочий collector/deployer. Нет real readiness, deploy gate, межхостового fencing или измерения эксплуатационного SLO.

## Происхождение и границы переноса

Источник решения — принятый ZIP **Infrastructure Consolidation 01A**, SHA-256 `3b54cea2842cfbf11400d73270d2561a05ee568d31ac68c33ca01d58ec88f7d2`. В нём `FILE_PROVENANCE.tsv` связывает ранние отпечатки Storage-01 с байтами трёх backup; `evidence/DIFF_PROOF.json` фиксирует обратимый replay для трёх точных U0 diff. Для Python был закреплён совпадающий scratch post-image, для HTML и JS — 3 и 5 групп буквальных замен. Номера ниже относятся к историческим post-images, **не** к этому дереву Git.

| Исторический источник / SHA-256 diff из 01A | Что перенесено по смыслу → новая реализация | Что не перенесено |
|---|---|---|
| `panel_server.py`, P:27–35, 241–296, 677–718; `diffs/01-panel_server.py.diff` · `29e44e749ab28b37e9aacc8c3d4beed87fd5830256ab970ee130d0b18021c770` | Класс 02: точный Host → [пассивный endpoint](server.mjs). Класс 05 REQUIRES_FIX → [новый регистр поколений](snapshot.mjs) и [односторонний вход](feed.mjs). | Активный build_state, force-refresh, TTL от завершения сбора, inspect, конфигурации и команды. |
| `index.html`, H:24–26; `diffs/03-index.html.diff` · `399726b3f3f2d45a73979ae9b655d88c673bf4eb73338d897d9b7032f6e08406` | Отображение политики «30 с / пауза» → [новый интерфейс](index.html). | Кнопки deploy/migrate и их подписи. |
| `app.js`, J:304–306, 371, 406–416; `diffs/04-app.js.diff` · `7751ed210dfccc91bb6518b2885fed121506a58a2c9c9a9390ad62b7a4dace71` | Классы 06/07, QA-02: период, hidden/busy, возврат к чтению → [новый контроллер](polling.mjs). | `?fresh=1`, обновление после команд, action handlers, AI/Ollama. |

**Исторический импорт байтов: отсутствует.** Повторно проверены архив, manifest и байты diff, а не работающий сервер или полные файлы в WSL. Новые schema/fences/deadline и тесты — реализация принятого контракта, а не атрибуция историческому коду. Прежний инфраструктурный аудит остаётся PARTIAL.

[Hosting Standard](../hosting/contracts/README.md) и [матрица приёмки](../hosting/contracts/acceptance.md) неизменны. Только локальные O1/O2 и ограниченный вывод I1b. Полные G2, O3, T04, T07, T12 и T13 не закрыты. G1_LINUX целевой среды NOT_RUN. QA-03 (зависимости docs-site), I2 и независимая QA этого кандидата остаются отдельно.
