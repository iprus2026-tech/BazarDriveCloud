# Наблюдаемость: что можно считать фактом

[Стандарт хостинга](README.md) не вводит SDK, collector, exporter или Command Center. Этот контракт определяет границы допустимой будущей реализации и то, какие выводы вправе сделать оператор.

## D01

OTel model/OTLP local collector/storage; Monium exporter отсутствует по умолчанию, separate approved egress.

[HOST-07](README.md#host-07), [HOST-12](README.md#host-12), [HOST-13](README.md#host-13) · QA-HOST-01 · [R01+ / R01−](acceptance.md#r01) · **NOT_RUN**.

**Четыре независимых канала:**

| Канал | Кто пишет, куда идут данные |
|---|---|
| Product/VC telemetry | В предложенной схеме SDK пишет по OTLP в **локальный** receiver. Collector повторно проверяет схему и разделяет контуры; отдельное локальное хранилище обслуживает пассивную read-проекцию. Collector сам не хранилище. |
| Будущий Monium exporter | **Cloud export OFF**: нет пути, credential, вызова, retry или облачного fallback, включая аварийный режим. Ни SDK, ни модель не обходят collector. Возможное включение — отдельный GO на фиксированные endpoint/project, TLS, signal scopes, write-only identity, регион, retention и стоимость. |
| Control audit | Независимый защищённый writer сохраняет intent до эффекта и наблюдаемый outcome; Inspector имеет отдельный read-доступ. Audit Trails не заменяет прикладной журнал. |
| QA Evidence | Независимый reviewer связывает тест с release/fixture digest, UTC, границей и наблюдаемым исходом. Нет доказательства — NOT_VERIFIED; архив трасс не заменяет проверку. |

Для будущего cloud gate недостаточно ответа OTLP: проверить поиск полученного агрегата, единицы, histogram/temporality, преобразование attributes в labels, drops/lag, deny чужому project и отзыв identity. Это не выбор или настройка сервиса в #823.

## D02

Field-level allowlist до очереди, случайные корреляции, бюджеты cardinality/TTL/sampling, запрет prompt/PII/GPS/private messages/token contents.

[HOST-06](README.md#host-06), [HOST-11](README.md#host-11), [HOST-12](README.md#host-12), [HOST-13](README.md#host-13), [HOST-18](README.md#host-18) · QA-HOST-01 · [R01+ / R01−](acceptance.md#r01) · **NOT_RUN**.

Разрешены только зарегистрированные имена сигналов, bounded operation/result class, применимый существующий enum, contour, service/env/slot и duration bucket. Неизвестное поле опускают или относят к фиксированному `other`; ошибка схемы не уходит в лог. До буфера и повторно перед экспортом применяется allowlist. Доверенный проект задаёт получатель, а не внешний baggage.

Trace ID (128 бит) и span ID (64 бита) случайны, проверяются на границе и остаются в локальных traces/logs, не в metric labels. Асинхронный producer/consumer связывают span link; operation ID принадлежит audit. Исключить order/trip/offer/user/chat IDs, имена, телефоны, IP, адреса/координаты, GPS, сообщения, URL/query, prompt/ответ модели и tokenized text, credentials, env/stack dump и SQL binds. Постоянный хеш идентификатора не обезличивает его. Связь фактов для когорты остаётся внутри разрешённой проекции, наружу — агрегат; не переносить IDs между VC и продуктом.

**Параметры R1 для обсуждения, не установленные лимиты:**

| Что ограничивается | Предложение |
|---|---|
| Cardinality | ≤512 активных рядов на семейство на collector за 15 минут; ≤4096 на контур с учётом buckets. Overflow учитывается фиксированным счётчиком, не новым label. |
| Sampling | Head sampling 5% обычных traces. SLI-агрегаты считают каждую допустимую операцию независимо от sampling; error counters полные при наличии покрытия, 100% error traces не обещаны. Audit не сэмплируется. |
| Память и очередь | Из 512 MiB: 192 collector, 96 локальный buffer/exporter, 96 journal writer, 128 reserve; storage учитывают отдельно. Batch ≤128 записей и ≤64 KiB, очередь ≤32 batches, retry с jitter — до 3 попыток / 30 s. |
| Хранение | Traces 24 h / 256 MiB, sanitized logs 7 d / 512 MiB, metrics 14 d / 512 MiB. При раннем eviction показывать фактическое покрытие. Audit отдельно (ориентир 30 d + защищённый архив), без удаления незакрытых операций. Evidence — отдельные сроки владельца. |

## D03

Product telemetry best effort без блокировки requests; mandatory audit fail-closed для новых control commands; QA Evidence независима.

[HOST-08](README.md#host-08), [HOST-12](README.md#host-12), [HOST-13](README.md#host-13) · QA-HOST-01 · [R01+ / R01−](acceptance.md#r01) · **NOT_RUN**.

Приложение не ждёт flush и не откатывает успешную операцию из-за недоступного sink. При переполнении — bounded retry, сброс обычных spans, счётчик потерь и stale/UNKNOWN; никаких restart продукта или отправки в запасной cloud. У audit свой резерв. До эффекта нет durable intent — **DENY, эффектов 0**. После возможного эффекта нет outcome — **UNKNOWN**: блок следующего writer до сверки с целью, без повторного запуска. QA не выводит PASS из лога или отсутствия ошибок.

## D04

17 lifecycle строк на pinned order/offer/assignment/Ride truth; SLI/SLO и coverage gaps; отдельно VC, M01, Ollama, Academy.

[HOST-05](README.md#host-05), [HOST-07](README.md#host-07), [HOST-12](README.md#host-12), [HOST-17](README.md#host-17) · QA-HOST-01 · [R02+ / R02−](acceptance.md#r02) · **NOT_RUN**.

Не смешивать order, offer, assignment и Ride. Закреплённые [SQL-контракт](https://github.com/iprus2026-tech/BazarDriveCloud/blob/d773a46c3c1031e5c13b093ee0c2eab69f2454ec/server/migrations/0001_phase1_init.sql), [authority переходов](https://github.com/iprus2026-tech/BazarDriveCloud/blob/d773a46c3c1031e5c13b093ee0c2eab69f2454ec/server/src/domain/ride-transition-authority.js) и [Backend Spine Inspector](https://github.com/iprus2026-tech/BazarDriveCloud/blob/d773a46c3c1031e5c13b093ee0c2eab69f2454ec/docs-site/docs/processes/backend-spine-inspector.md) — источники, а не разрешение на pilot. Ни одна из строк не вводит новый endpoint, статус или инструментирование.

| R1 / фаза | Зрелость источника | Правило подсчёта и предел вывода |
|---|---|---|
| [PT01](https://github.com/iprus2026-tech/BazarDriveCloud/blob/d773a46c3c1031e5c13b093ee0c2eab69f2454ec/server/src/services/orders/index.js) · Создание заказа | SERVER; pilot gated | Только успешный commit создания; intent PWA OFF отдельно. Повтор запроса ≠ новый заказ без доказательства commit. |
| [PT02](https://github.com/iprus2026-tech/BazarDriveCloud/blob/d773a46c3c1031e5c13b093ee0c2eab69f2454ec/server/src/services/orders/index.js) · Поиск водителя | PROXY; auto-dispatch GAP | Возраст открытого заказа до первого eligible offer. Это proxy, не доказательство broadcast, присутствия или числа увидевших. |
| [PT03](https://github.com/iprus2026-tech/BazarDriveCloud/blob/d773a46c3c1031e5c13b093ee0c2eab69f2454ec/server/src/services/matching/index.js) · Подача предложения водителем | SERVER; pilot gated | Upsert на пару driver/order, изменённая ставка/re-send — не новый уникальный адресат. sent не доставка. |
| [PT04](https://github.com/iprus2026-tech/BazarDriveCloud/blob/d773a46c3c1031e5c13b093ee0c2eab69f2454ec/server/src/services/matching/index.js) · Доставка предложения/показ | GAP; optional client view | Owner list read показывает выдачу в ответе, не просмотр человеком. Нет подтверждённого end-to-end delivery ACK. Future UX impression только synthetic, отдельно. |
| [PT05](https://github.com/iprus2026-tech/BazarDriveCloud/blob/d773a46c3c1031e5c13b093ee0c2eab69f2454ec/server/src/services/matching/index.js) · Назначение и принятие | SERVER; pilot gated | Select транзакционно принимает один offer, отвергает peers, создаёт ACCEPTED assignment и ride DRIVER_EN_ROUTE; считать commit, не клик. |
| [PT06](https://github.com/iprus2026-tech/BazarDriveCloud/blob/d773a46c3c1031e5c13b093ee0c2eab69f2454ec/public/src/screens/active_ride.js) · Принять или пропустить в UI | CLIENT_ONLY; skip authority GAP | Клик Пропустить показывает notice; клик Принять не заменяет server assignment. withdrawn, rejected, expired и молчание не синонимы skip. |
| [PT07](https://github.com/iprus2026-tech/BazarDriveCloud/blob/d773a46c3c1031e5c13b093ee0c2eab69f2454ec/server/src/domain/route-computation.js) · Расчёт маршрута | PURE/FIXTURE; HTTP DARK | Pure нормализация Directions без live caller; PWA stub может вернуть null. Не отправлять geometry, labels/координаты. |
| [PT08](https://github.com/iprus2026-tech/BazarDriveCloud/blob/d773a46c3c1031e5c13b093ee0c2eab69f2454ec/server/src/domain/route-computation.js) · ETA до pickup | PROXY; actual ETA GAP | eta_min в предложении либо нормализованное duration — estimate. Для качества нужен связанный с тем же горизонтом authoritative arrival; без него unknown. |
| [PT09](https://github.com/iprus2026-tech/BazarDriveCloud/blob/d773a46c3c1031e5c13b093ee0c2eab69f2454ec/server/src/domain/receipt-amounts.js) · Цена и квитанция | SERVER interim fare; final tariff GAP | Receipt driver-only, completed и write-once; interim basis accepted_offer, иначе order_estimate. estimate, receipt и расчёт окончательного тарифа различны. |
| [PT10](https://github.com/iprus2026-tech/BazarDriveCloud/blob/d773a46c3c1031e5c13b093ee0c2eab69f2454ec/server/src/domain/route-computation.js) · Платные дороги | PURE/FIXTURE; toll price GAP | Advisory presence по classes/toll_collection в pure normalizer. Нет авторитетной стоимости проезда; отсутствие сигнала ≠ нулевая цена. |
| [PT11](https://github.com/iprus2026-tech/BazarDriveCloud/blob/d773a46c3c1031e5c13b093ee0c2eab69f2454ec/server/src/domain/ride-status.js) · Подъезд и прибытие | SERVER transition | DRIVER_EN_ROUTE → DRIVER_APPROACHING_PICKUP → WAITING_PASSENGER; последнее ставит arrivedAt. Это status/commit, не физический GPS-proof. |
| [PT12](https://github.com/iprus2026-tech/BazarDriveCloud/blob/d773a46c3c1031e5c13b093ee0c2eab69f2454ec/server/src/services/ride-state/index.js) · Ожидание и no-show | SERVER + CLIENT policy | Только назначенный driver и WAITING_PASSENGER; повтор NO_SHOW no-op. Order и assignment при этом CANCELED. Таймер PWA не пишет факт. |
| [PT13](https://github.com/iprus2026-tech/BazarDriveCloud/blob/d773a46c3c1031e5c13b093ee0c2eab69f2454ec/server/src/domain/ride-transition-authority.js) · Начало поездки | SERVER transition | Driver или участвующий passenger boarding по правилам; order синхронизируется в той же транзакции. |
| [PT14](https://github.com/iprus2026-tech/BazarDriveCloud/blob/d773a46c3c1031e5c13b093ee0c2eab69f2454ec/server/src/domain/ride-transition-authority.js) · Завершение поездки | SERVER terminal | Driver forward и sync order; статус terminal. Write-once receipt — отдельное наблюдение PT09. |
| [PT15](https://github.com/iprus2026-tech/BazarDriveCloud/blob/d773a46c3c1031e5c13b093ee0c2eab69f2454ec/server/src/services/orders/index.js) · Отмена | SERVER; two authorities | До assignment отдельная отмена заказа CREATED→CANCELED; после — authority участника Ride. Passenger не отменяет IN_PROGRESS; terminal freeze. |
| [PT16](https://github.com/iprus2026-tech/BazarDriveCloud/blob/d773a46c3c1031e5c13b093ee0c2eab69f2454ec/server/src/repositories/notification_outbox.js) · Уведомления | SERVER ledger; delivery DARK | accepted transition → status_change и ride.status_changed.v1 outbox в одной tx; повтор/отказ не создаёт вторую запись. Enqueue ≠ fan-out/delivery. |
| [PT17](https://github.com/iprus2026-tech/BazarDriveCloud/blob/d773a46c3c1031e5c13b093ee0c2eab69f2454ec/server/src/domain/ride-status.js) · Ошибки и зависшие фазы | DERIVED diagnostic, not status | Bounded ошибки/retry/timeout; возраст последнего подтверждённого перехода по допустимой фазе. Различать отсутствие новых событий, stale collector, человеческое ожидание и terminal. |

Карточка read view показывает источник, окно, release, scope, freshness, знаменатель и coverage. Backend-OFF, synthetic и API-ON — разные когорты. Drill-down только к короткоживущей redacted trace; у viewer нет команд или доступа к рабочей DB. Возраст непрочитанного outbox source при известном watermark — свежесть проекции, **не** возраст недоставленного сообщения: до consumer ACK delivery UNKNOWN.

**Предлагаемые SLI/SLO (не SLA и не результаты измерений):**

- S1: за 7 d ≥99% eligible logical operations завершаются подтверждённым результатом за 10 s. Учитывать timeout/5xx/неразрешённый UNKNOWN в ошибках, отделять штатные policy denial; без надёжной дедупликации logical SLI неизвестен, request-level публиковать отдельно.
- S2: на eligible API-ON попытках p95 завершённых ≤1 s, 5xx/timeout <1% за rolling 7 d; timeouts считать отдельно, warm/cold и synthetic разделять. При n<100 или отсутствии покрытия — INSUFFICIENT_DATA.
- S3: для каждого применимого committed изменения Ride ровно одна соответствующая source/outbox запись; для idempotent no-op — ноль. Цель 100% в отдельно разрешённой synthetic выборке, не SLO доставки.
- S4: ≥99% ожидаемых активных минут за 7 d имеют snapshot age ≤60 s; heartbeat и drops видны. Stale не означает ноль ошибок. Ожидание, отмена, skip и no-show — распределения зрелых когорт K1/K2, не SLO поведения людей.

**Отдельная synthetic-проекция:** VC — допущенные runs, teardown, очередь и stale lease; MAESTRO — proposals/deny/STOP, не успешные действия; Ollama — metadata отдельно от inference, только агрегированные counts, не содержимое; Academy — curriculum/release и synthetic результаты, не системные права. Никакой из этих сигналов не запускает действие.
