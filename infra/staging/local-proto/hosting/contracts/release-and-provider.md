# Допуск релиза и предел облачного паритета

У каждой управляющей операции есть именованный principal, разрешённое действие, точная цель, digest/generation, срок и независимое наблюдение результата. Ниже — критерии будущей репетиции. **Локальный результат не заменяет cloud proof.** [Контракт staging и gates #823](../../../README.md) сохраняют исходные классификации, включая узкий disposable WIF/S3 authentication proof. Выбор облачных ресурсов, оплата и исполнение не разрешены.

## От сборщика до получателя

Builder работает в Development/CI и может публиковать только назначенный артефакт; не даёт себе независимую QA-приёмку или rollout. Receiver проверяет подписанную аттестацию либо утверждённый эквивалент и фактические байты, имеет scoped pull, а не push. Manifest связывает contour/target, commit/tree, allowlisted context, lockfile, toolchain, base image/platform, registry digest, asset/API/schema compatibility, миграционные фазы и независимые QA refs. У Product и VC отдельные manifests. Доверенный digest не заменяет разрешение владельца на конкретное действие.

По умолчанию новые ingress/egress закрыты. Клиент идёт через gateway, обычный трафик — только на active API, scoped probe адресует candidate; gateway-auth не заменяет product-auth, CORS не заменяет аутентификацию. Для management viewer читает только ограниченную проекцию, operator проходит отдельный broker, а не shell. У deployer нет DDL; у runtime нет owner/DDL, миграционных или чужих DB-прав. Metadata viewer не читает secret payload; backup writer не может ни удалить историю, ни назначить restore. Проверяют effective rights, включая наследование, mounts и альтернативные пути; loopback, OS Login и имя сети сами по себе не grant.

## D05

Separate target для candidate; auto-active revision не проверяет safety. Явное переключение маршрута и postcondition обоих направлений.

[HOST-02](README.md#host-02), [HOST-07](README.md#host-07), [HOST-09](README.md#host-09), [HOST-19](README.md#host-19) · QA-HOST-02 · [R03+ / R03−](acceptance.md#r03) · **NOT_RUN**.

У Serverless Containers новая revision автоматически становится active. Публикация в уже обслуживающий container не доказывает нулевой трафик. Проектный вариант: два отдельно адресуемых target A/B, test invoker отдельно, обычный маршрут закреплён на A. До передачи трафика проверить digest, ноль обычных вызовов B, A/S1 и B/S1, прежний совместимый digest, headroom и текущий scope/epoch. Отдельный promote GO, проверка config под fence, смена routing generation, затем независимая проверка **фактических** slot/digest, semantic readiness и product postcondition. Сбой после reload — вернуть только доказанно совместимый A и проверить маршрут в обратном направлении; если результат не доказан — QUARANTINED. Возврат revision/трафика не возвращает схему, данные или прежние права; API promote не активирует PWA.

## D06

Cold start, suspend/no CPU, ephemeral FS, потерянные connections, timeout, concurrency и restart; постоянный worker выделяется по контракту.

[HOST-08](README.md#host-08), [HOST-11](README.md#host-11), [HOST-16](README.md#host-16), [HOST-19](README.md#host-19) · QA-HOST-02 · [R03+ / R03−](acceptance.md#r03) · **NOT_RUN**.

Cold start входит в timeout; после suspend нет гарантии CPU, старого соединения или того же экземпляра. Writable FS в RAM временна. Intent/ledger, consumed permits, очередь и checkpoints переживают перезапуск вне instance. Ни PID/файл, ни concurrency=1 на экземпляр не исключают второго writer. При retry/504/обрыве ACK после возможного эффекта — сначала reconcile, не повторная mutation. Shutdown hook годится для best-effort drain, не для единственного commit. Проверять scale-out, backpressure, пулы DB, cold/warm и saturation отдельно.

Таймер в простаивающем API не является постоянным worker. Периодическое задание требует внешнего триггера и дедупликации; непрерывные outbox/heartbeat, lease renewal, Director или collector требуют собственного доказанного worker/scheduler и durable queue. Размещение — отдельное решение, не переход основного API в Compute. Ollama, MAESTRO, memory и Academy не компоненты API-контейнера.

## D07

Command-mode только кандидат; HTTP 200 и X-Task-Exit-Code не заменяют durable ledger, оба прохода и фактическую схему. Глобальное исключение между instances.

[HOST-02](README.md#host-02), [HOST-03](README.md#host-03), [HOST-08](README.md#host-08), [HOST-10](README.md#host-10), [HOST-15](README.md#host-15) · QA-HOST-03 · [R04+ / R04−](acceptance.md#r04) · **NOT_RUN**.

Command-mode — лишь один кандидат. Зафиксированная команда релиза принимает ссылку на **заранее одобренную** операцию, а не SQL/DSN/команду из запроса. Invoker, one-shot migrator и runtime разделены. Образ migrator имеет тот же immutable digest, что candidate; никакого startup SQL и fallback на active/tag. До первого эффекта сверяют DB identity/S0, manifest упорядоченных SQL hashes, scope/expiry, recovery point и generation, пишут durable intent под межэкземплярным lock/fence на целевой DB.

Ordered first apply и intended clean re-apply имеют **два различных phase ID**. Повтор доставки возвращает прежний outcome/IN_PROGRESS, изменённый payload для того же ID — conflict. На disposable PG отдельно проверяют A/S0, A/S1 и B/S1 (чтение **и запись**), backfill/data invariants и путь обратно к A/S1; B/S0 без доказанной совместимости не запускать. Нет необходимости менять схему — не делать SQL «на всякий случай».

Приёмка command-mode требует допустимого transport outcome, присутствующего валидного `X-Task-Exit-Code: 0`, обоих durable phase receipts и независимой проверки фактической схемы и данных. HTTP 200, exit=0 и readyz по отдельности недостаточны. Ненулевой exit — FAIL; отсутствующий/невалидный exit, partial commit, timeout, lost ACK или несогласованный ledger — UNKNOWN/quarantine. Остановить дальнейшие изменения до read-only reconcile; forward repair или side-by-side restore требуют нового GO.

## D08

Preview, cache до 5 min, новая автоматически active revision, upstream revocation и отдельная проверка отзыва старого секрета.

[HOST-03](README.md#host-03), [HOST-06](README.md#host-06), [HOST-09](README.md#host-09), [HOST-20](README.md#host-20) · QA-HOST-04 · [R05+ / R05−](acceptance.md#r05) · **NOT_RUN**.

Preview относится к интеграции Lockbox → Serverless Containers, не ко всем возможностям Lockbox. Передача версии требует **новой revision**, сама способной стать active. Доступ SA ограничивается нужным secret; при собственном KMS key — подходящая роль на этом ключе, не глобальный admin. В manifest — лишь opaque version refs. Values не попадают в build, state, argv, dump, telemetry, audit или Evidence. Windows DPAPI CurrentUser и NTFS ACL остаются на Windows, не в Linux runtime. Потеря профиля — отдельная процедура recovery/re-enrollment.

Ротация согласует secret, auth map и исполняемую конфигурацию: pending → staged/tested → switch → verify → committed. После снятия IAM-права экземпляр может сохранять значение до **пяти минут**; это не отзыв уже выданного credential у потребителя. При компрометации закрывают затронутую capability/route и отзывают на target. Нужен положительный контроль новой generation и отказ старой для прежних и новых instances в окне cache и после него. Без постпроверки — REVOKE_NOT_VERIFIED/quarantine. До необратимого отзыва возврат допустим только на всё ещё разрешённое, проверенное поколение; после — roll-forward либо recovery с **новым** grant. Один rename не атомарная замена token/map/running config.

## D09

Digest-bound provenance + SBOM + scoped scan coverage + severity policy + named time-limited owner exception; отсутствие coverage ≠ PASS.

[HOST-01](README.md#host-01), [HOST-02](README.md#host-02), [HOST-06](README.md#host-06), [HOST-17](README.md#host-17) · QA-HOST-05 · [R06+ / R06−](acceptance.md#r06) · **NOT_RUN**.

Привязать к **одному** registry digest и platform: provenance чистой сборки и доверенного issuer; SBOM с OS, application и transitives (предлагаемые форматы SPDX/CycloneDX); scanner/version, timestamp, advisory snapshot если доступен, фактически распознанные компоненты и непокрытые области; independent QA и решение о риске. SBOM не scan. SBOM-only ОС, language coverage только по запросу, scanner error, просроченный отчёт или другой digest — не «ноль уязвимостей». Пробел закрывает одобренная проверка либо release остаётся на HOLD.

Предложенная severity policy — блокировать Critical/High, для Medium/Low назначать owner/deadline. Ориентир свежести 7 d и повтор после существенного advisory — на утверждение. Исключение возможно только по политике владельца и **не от builder**: подписавший владелец, точные digest/SBOM и findings/gaps, компенсирующая мера, residual risk, expiry/отзыв и retest. Receiver проверяет всё это и для rollback. Никакого scan on push или платной операции без paid GO; secret scan текста не является image scan.

## D10

Развести billing notification, quotas, local enforced ceilings, admission и owner paid GO. Notification не выключает сервисы.

[HOST-03](README.md#host-03), [HOST-08](README.md#host-08), [HOST-11](README.md#host-11), [HOST-17](README.md#host-17) · QA-HOST-06 · [R07+ / R07−](acceptance.md#r07) · **NOT_RUN**.

Эти пять решений независимы:

| Контроль | Что он разрешает заключить |
|---|---|
| Billing budget / threshold | Получатель уведомлён о расходе; это не hard stop и не команда погасить active service. |
| Provider quotas/limits | Ограничено конкретное измерение ресурса; не обещано наличие headroom и не согласована сумма. |
| Local hard limits | CPU/RAM/PID/очередь/диск ограничены фактически на host и workload. Не объявлять общий потолок WSL per-target квотой. |
| Admission новой работы | Проверить свежие usage/quota, worst-case retries/cost и запас каждого физического тома после retained releases, PG/WAL, logs и временного restore. Unknown → HOLD, не освобождать место удалением recovery point или audit. |
| Owner paid GO | Точный target/folder, действие, срок, валюта, потолок и ответственный. Ни достаточная quota, ни WIF/релизный допуск не дают права на расходы. |

Аппаратные замеры прежней среды не являются текущей ёмкостью. Пороги и расписания R1 — предложения: до установки требуется подтверждённый ресурсный профиль, а не перенос значений с прежнего стенда.

## Recovery

Backup artefact, конфигурация, PG-consistent chain и revocation/authority state имеют разные способы защиты. Копии на одном диске или под тем же доверенным администратором не покрывают потерю этого домена. Отдельные custodian, off-host copy, ключи и проверка целостности. При restore — новая изолированная цель, deny egress, synthetic identities, совместимый digest/схема и проверка cold restart, read/write/ACL и запрета старых grants. RPO измеряют от T0 до последней подтверждённой восстановленной записи; RTO — от T0 до проверенной готовности услуги. Наличие копии, открытая панель или переключение слота не доказывают restore. Только после сверки write gap, защиты от двойной записи и **отдельного** решения владельца возможен cutover.

## D14

PutObject If-None-Match:* и If-Match/ETag, policy keys подтверждены; contention, owner-safe unlock и crash recovery у конкретного OpenTofu не доказаны.

[HOST-08](README.md#host-08), [HOST-13](README.md#host-13), [HOST-14](README.md#host-14), [HOST-15](README.md#host-15) · SUPP-OS · [R09+ / R09−](acceptance.md#r09) · **NOT_RUN**.

Object Storage документирует `PutObject` с `If-None-Match: *` (создать при отсутствии объекта), `If-Match` с ETag и policy keys `s3:if-none-match` / `s3:if-match`. Это возможность API, не доказательство того, что закреплённая версия OpenTofu правильно её использует. Для #823 остаётся отдельный disposable proof: ровно один держатель при contention, fencing/owner-safe unlock, stale ETag, потеря ACK, crash recovery, отсутствие порчи state и cleanup. До terminal proof и решения по durable lifecycle — HOLD, без durable bootstrap. Аутентификация disposable backend, документация провайдера и локальные fixtures этот gate не закрывают.
