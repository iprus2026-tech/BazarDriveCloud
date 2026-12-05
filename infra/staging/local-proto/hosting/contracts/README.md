# Стандарт локального хостинга BazarDrive

**Назначение BD-Deploy-Staging-01 — BAZARDRIVE LOCAL CLOUD, Cloud Rehearsal Environment.** Здесь принимают идентифицированные, собранные и проверенные релизы. Разработка и сборка ведутся вне hosting. Это назначение выделенной среды, а не переименование работающего прототипа или утверждение, что защита уже действует.

Владелец принял [редакцию 01A-R1](provenance.md) с вердиктом **INDEPENDENT_STATIC_QA_PASS**. HOST — требования к результату; предложенные механизмы, числа и провайдерские сервисы не являются утверждёнными настройками. Эквивалентный механизм требует решения владельца и наблюдаемого результата. При отсутствии доказательства допуск закрыт; при расхождении фактов или неизвестном эффекте — STOP. **Enforcement, runtime, cloud deployment, AI execution и recovery: NOT_RUN.**

**Product Runtime и Virtual City Runtime выпускаются независимо.** Город испытывает закреплённый релиз продукта только на отдельном экземпляре со своей disposable PostgreSQL. У него нет даже read-доступа к рабочей PG, путей к hosting broker или полномочий над слотами. Свои manifests, сети, identities, volumes, память и Evidence; никакого fallback на shared GREEN/BLUE. Общий host admin или Docker daemon — общая точка доверия, а не изоляция недоверенных участников. Совместное ядро/daemon годится только для доверенных synthetic fixtures; независимость recovery проверяется в другом failure domain.

| Что нужно решить | Где искать |
|---|---|
| Что можно наблюдать, записывать и экспортировать? | [D01–D04: данные и наблюдаемость](observability.md) |
| Что требуется для допуска артефакта, смены слота, миграции, отзыва и расходов? | [D05–D10, D14: release и границы облачного доказательства](release-and-provider.md) |
| Кто может предложить действие, кто вправе его выполнить? | [D11–D13: полномочия агентов](agent-permissions.md) |
| Как отличить подтверждение от отсутствия эффекта или неизвестного исхода? | [Пары приёмки T01–T20 и R01–R09](acceptance.md) |
| Какая версия принята и что осталось вне Git? | [Происхождение и перенос](provenance.md) |

## Обязательные границы

### HOST-01

**Разработка вне сервера.** Разработка, Git и сборка относятся к Development/CI. BD-Deploy-Staging-01 принимает релиз, а не изменяемую рабочую копию.

Предложенный механизм: Отдельные writer-права и файловые корни; API приёма только для release manifest и артефакта. На hosting нет developer credentials и writable mount исходников; исправление проходит новый release.

Приёмка: I5 · [T01+ / T01−](acceptance.md#t01).

### HOST-02

**Неизменяемый релиз.** Разворачивать проверенные байты по digest; commit, tag или OCI label по отдельности недостаточны.

Предложенный механизм: Manifest связывает полный SHA/tree, context digest, lockfile, base image/platform, artifact/registry digest, schema contract, QA и доверенную аттестацию. Receiver проверяет подпись либо эквивалентный утверждённый канал доверия и raw digest до установки.

Приёмка: I5 · [T02+ / T02−](acceptance.md#t02).

### HOST-03

**Идентичности и наименьшие права.** Различать владельца допуска, оператора, сборщика, deployer, migrator, runtime, backup и reviewer. Не наследовать административные полномочия по названию роли.

Предложенный механизм: Назначенные principals, минимальный scope ресурса/операции, срок и отзыв; привилегированный доступ оператора отдельно от обычного, персональная сильная аутентификация. Нет self-grant или взаимной impersonation служебных ролей.

Приёмка: I2/I4 · [T03+ / T03−](acceptance.md#t03).

### HOST-04

**Маршруты по allowlist.** Плоскости наблюдения, управления, приложения, данных и recovery имеют разные доступы; по умолчанию новые соединения запрещены.

Предложенный механизм: Отдельные сети и endpoints, ingress и egress ACL/firewall, явные источники/получатели и политики mounts. Loopback/сетевое имя не является identity.

Приёмка: I1/I2 · [T04+ / T04−](acceptance.md#t04).

### HOST-05

**Данные продукта и города раздельны.** Product backend/PG — источник продуктовой истины. VC имеет отдельное состояние и испытывает отдельный закреплённый product release со своей disposable PG.

Предложенный механизм: Разные instance IDs, principals, volumes, сети и release manifests; allowlist связывает run ID → test DB до старта. Запрет fallback на GREEN/BLUE shared PG.

Приёмка: I4/I5 · [T05+ / T05−](acceptance.md#t05).

### HOST-06

**Секреты вне supply chain.** В Git, build context, образе, логе, Evidence, конфигурации UI и state/plan IaC нет значений секретов.

Предложенный механизм: Защищённое хранилище, ссылки на версии, раздельные metadata/read-payload rights, ввод доверенным каналом и ограниченная выдача нужной службе. DPAPI CurrentUser и NTFS ACL остаются Windows boundary.

Приёмка: I2/I5 · [T06+ / T06−](acceptance.md#t06).

### HOST-07

**Панель: наблюдать не значит командовать.** Read-only панель и command broker разделены технически. Управление требует operator identity и явно разрешённого действия.

Предложенный механизм: Пассивная read-проекция без write capability. Для команд — проверка principal, роли, Host/Origin для browser, защита от подделки запроса, ограниченный JSON-object и срок; отдельный доверенный канал небраузерного клиента.

Приёмка: I1/I2 · [T07+ / T07−](acceptance.md#t07).

### HOST-08

**Один управляющий writer.** Команда имеет operation ID и ожидаемое поколение. Повтор, гонка и restart не должны повторно выдать эффект.

Предложенный механизм: Защищённый durable intent/journal, связка idempotency key + principal + request digest, межпроцессная сериализация. Recheck scope, expiry и generation непосредственно перед эффектом; неизвестный исход → quarantine.

Приёмка: I2/I3 · [T08+ / T08−](acceptance.md#t08).

### HOST-09

**Управляемые BLUE/GREEN.** Нулевой трафик кандидата, отдельный GO на promote и проверяемый возврат предыдущего совместимого поколения.

Предложенный механизм: Отдельные slot/digest, immutable routing generation, config test до reload, проверка фактического маршрута и semantic readiness после. Если компенсация не доказана — карантин.

Приёмка: I1/I3 · [T09+ / T09−](acceptance.md#t09).

### HOST-10

**Совместимая shared PostgreSQL.** Трафик слотов разделён, схема общая. Только точно закреплённый one-shot migrator, отдельный от runtime/startup.

Предложенный механизм: DB target + role + immutable digest + ordered SQL hashes + rehearsal receipt; A/S1 и B/S1, допускаемый re-apply и restore plan. Никакого fallback на active или tag.

Приёмка: I4/I5 · [T10+ / T10−](acceptance.md#t10).

### HOST-11

**Ограничение ресурсов.** Принимать работу только при наличии подтверждённого запаса RAM, CPU, PID, диска и времени; ресурсный дефицит не переносить на активный слот.

Предложенный механизм: Раздельные бюджеты процесса, контейнера и общего хоста, log rotation, контроль free space на фактическом диске VHDX, bounded queue; отказ при нехватке.

Приёмка: I5 · [T11+ / T11−](acceptance.md#t11).

### HOST-12

**Наблюдаемость и сигналы готовности.** Отделять DB-free liveness от schema-aware readiness, а показатели приложения — от SLO и признака допуска.

Предложенный механизм: Ограниченный collector, TTL и возраст/UNKNOWN; метрики latency, errors, backlog, headroom, DB и backup age. Alert идёт ответственному человеку; не запускает deployment.

Приёмка: I1/I3 · [T12+ / T12−](acceptance.md#t12).

### HOST-13

**Журналы трёх назначений.** Разделять operational logs, независимый audit trail управления и редактированное QA Evidence.

Предложенный механизм: Allowlist полей, границы объёма/ретенции, отдельный append writer и reviewer. До внешнего эффекта записать intent; закрывать outcome только по наблюдению.

Приёмка: I1/I2 · [T13+ / T13−](acceptance.md#t13).

### HOST-14

**Резервная копия за пределами общей точки отказа.** Артефакт, конфигурация, данные PG и authority state требуют разных способов копирования; копия на том же диске не покрывает его потерю.

Предложенный механизм: Версии, зашифрованная независимая копия, отдельный custodian, manifest и проверка целостности; PG-consistent base backup + WAL или другой одобренный метод под целевой RPO.

Приёмка: I4 · [T14+ / T14−](acceptance.md#t14).

### HOST-15

**Восстановление доказывается отдельно.** Backup PASS не является restore PASS. Восстанавливать сначала в изолированное назначение, не поверх источника.

Предложенный механизм: Отдельный Recovery, deny внешних путей, проверка release/schema/ACL и поколений, фактические RPO/RTO. Cutover и разрешение новых записей — отдельное решение.

Приёмка: I4 · [T15+ / T15−](acceptance.md#t15).

### HOST-16

**Запуск после перезагрузки.** Разрешённый штатный автозапуск восстанавливает только последний подтверждённый релиз и не выполняет update, SQL, promote или rotation.

Предложенный механизм: Supervisor с зависимостями и restart limits; recovery scanner сверяет intent, digest и current generations. Ingress/команды закрыты до сверки и readiness.

Приёмка: I3/I4/I5 · [T16+ / T16−](acceptance.md#t16).

### HOST-17

**Агент не является оператором хостинга.** Source merge, зелёный CI, совет MAESTRO, сообщение Telegram или успешное обучение не разрешают live deployment. Персоны, LLM и MAESTRO не управляют хостингом.

Предложенный механизм: Нет raw socket/эквивалентных CLI credentials, ключей, shell или command route у этих ролей. Builder публикует только кандидат; отдельные release approval и broker admission связаны с digest.

Приёмка: I2/I5 · [T17+ / T17−](acceptance.md#t17).

### HOST-18

**Размещение и классификация данных.** Для cloud: backend и PostgreSQL физически в РФ по BD-DOCS-047; новые sinks/backups/логи проверяются по требованиям размещения. На репетиции только синтетические данные.

Предложенный механизм: Регион/зоны и назначение каждого класса данных одобряются по inventory. Контроль egress, запрет неутверждённых трансграничных flows; локальная география не сертифицирует облачную.

Приёмка: I4/I5 и #823 · [T18+ / T18−](acceptance.md#t18).

### HOST-19

**Bootstrap не является upgrade.** Разрушительный bootstrap разрешим только на специально выделенной пустой одноразовой цели. На действующем hosting upgrade недеструктивен.

Предложенный механизм: Разные entrypoints и identities; проверка environment ID и ownership, inventory перед первым эффектом, stop при существующих данных. Upgrade меняет только допустимое неактивное поколение.

Приёмка: I4/I5 · [T19+ / T19−](acceptance.md#t19).

### HOST-20

**Согласованные credentials и запрет возрождения отозванных прав.** Версия защищённого значения, auth map и исполняемая конфигурация должны соответствовать одной подтверждённой generation.

Предложенный механизм: Pending/active/revoked IDs; durable prepare/switch/verify/commit. После отзыва — только roll-forward либо recovery с новым grant. Ни restore journal, ни reboot сами не дают прав.

Приёмка: I2/I3/I4 · [T20+ / T20−](acceptance.md#t20).

## Последовательность внедрения

Кодовые срезы ниже не входят в стандарт. Для первого нужны независимая QA **интеграции**, отдельное решение владельца и интегрированный стандарт. Даже тогда merge source не означает release build или разрешение на deploy.

| Срез | Предмет отдельного решения |
|---|---|
| **BD-LOCAL-INFRASTRUCTURE-I1A** | Только **один non-secret шаблон gateway** как единый источник nginx configuration, без второй копии в bootstrap; изолированные positive/negative fixtures обычного и candidate маршрутов. Anonymous gateway-401 не раскрывает `X-Staging-Slot`; authenticated upstream `UNAUTHENTICATED` сохраняет свои status/body/slot и не маскируется под gateway denial. Никаких live-запросов, reload или импорта панели. |
| I1b | Пассивный viewer: возраст snapshot, TTL, UNKNOWN и ограниченный вывод. Не переносить активные probes в read GET; полная панель, OTel runtime и Monium exporter не поставляются этой интеграцией. |
| I2 | Именованный operator, scoped admission, межпроцессная сериализация, durable intent и повторная проверка перед эффектом. Сначала fake executor. |
| I3 | Раздельные операции promote/rollback и rotation. Проверяются post-promote отказ, возврат совместимого поколения и согласованность token/map/running config; иначе quarantine. |
| I4 | Доверенная независимая копия и side-by-side restore rehearsal; отдельно — pinned one-shot migrator, оба прохода, совместимость общей схемы и данных. |
| I5 | Чистая воспроизводимая сборка **вне** hosting; проверка артефакта, бюджета и upgrade на inactive. Destructive bootstrap — только на выделенной пустой одноразовой цели. |

[Облачный контракт staging](../../../README.md) и #823 имеют собственные execution gates. Стандарт не разрешает подготовку облака, PWA activation, подключение Ollama, расширенную реализацию AI security или начало Virtual City integration.
