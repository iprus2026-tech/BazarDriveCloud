# Приёмка: спецификация, не результаты

У каждого [требования HOST](README.md) есть положительный и отрицательный контроль. Пары R01–R09 уточняют их, а не заменяют. Все сценарии, включая 17 уточнений к R08, — **NOT_RUN**. Это критерии будущих, отдельно разрешённых испытаний с синтетическими входами на изолированной одноразовой цели. Локальный fake не подтверждает облачное исполнение.

При отказе проверяют **отсутствие запрещённого эффекта**, а не только код ответа. Для каждой стороны пары нужны task/approvalRef, digest релиза и fixtures/policy, роль, run/operation ID, точная цель и начальное состояние, expected/observed, exit/timeout, число эффектов, финальное состояние, cleanup, UTC, уровень проверки и ограничения. Это поля будущего редактированного Evidence, не рабочие квитанции. Проверяющий независимо сверяет обе стороны, сбои и отсутствие связи с рабочим GREEN.

## Базовые пары

### T01

**HOST-01 · Разработка вне сервера** — I5. Статус обеих проверок: **NOT_RUN**.

- **T01+**: Builder выпускает тестовый пакет вне hosting; receiver может только проверить его и установить в новое поколение.
- **T01−**: Попытка передать рабочий каталог или писать в исходники из hosting отклоняется. Предыдущее поколение не изменилось.
- **Что сохранить:** Список разрешённых входов, отпечатки release root до/после и решение receiver.

### T02

**HOST-02 · Неизменяемый релиз** — I5. Статус обеих проверок: **NOT_RUN**.

- **T02+**: Два чистых входа сборки дают заявленный воспроизводимый результат; на тестовом получателе хеши совпадают с независимой квитанцией.
- **T02−**: Подменённый blob, изменяемый tag вместо digest или receipt другого build блокирует install до записи runtime.
- **Что сохранить:** Manifest, immutable image ref, проверенная identity сборщика и независимого QA, итог допуска.

### T03

**HOST-03 · Идентичности и наименьшие права** — I2/I4. Статус обеих проверок: **NOT_RUN**.

- **T03+**: Авторизованный оператор выполняет только свою синтетическую операцию; диагностика доступна viewer без secret payload.
- **T03−**: Тот же viewer или отозванный оператор не может выдать роль, активировать релиз или применить DDL. Проверить права, унаследованные от родителя.
- **Что сохранить:** Матрица effective rights (без credential), разрешённый и отказной receipts.

### T04

**HOST-04 · Маршруты по allowlist** — I1/I2. Статус обеих проверок: **NOT_RUN**.

- **T04+**: Из утверждённой ingress-зоны доступен только нужный API через gateway; внутренние проверки проходят по разрешённому пути.
- **T04−**: Из Dev/VC или пользовательского сегмента не достижимы hosting PG, broker, engine и хранилище ключей. На недоказанной границе admission закрыт.
- **Что сохранить:** Матрица маршрутов и mounts, счётчики разрешённых и запрещённых соединений реплики.

### T05

**HOST-05 · Данные продукта и города раздельны** — I4/I5. Статус обеих проверок: **NOT_RUN**.

- **T05+**: Синтетический сценарий адресует только зарезервированный run и его DB, оставляет ноль ресурсов после согласованного teardown.
- **T05−**: Неверный target, совпадение volume или credentials между городом и hosting блокирует запуск до соединения/записи.
- **Что сохранить:** Отпечатки namespace/ресурсов и scope до/после, без строк БД.

### T06

**HOST-06 · Секреты вне supply chain** — I2/I5. Статус обеих проверок: **NOT_RUN**.

- **T06+**: Runtime получает только необходимую синтетическую версию; reviewer проверяет provenance по opaque ref.
- **T06−**: Canary не появляется в diff, image layers, stdout, audit или backup без защиты; UI/другая роль не получает payload.
- **Что сохранить:** Sanitized результаты проверок состава, прав и отсутствия canary.

### T07

**HOST-07 · Панель: наблюдать не значит командовать** — I1/I2. Статус обеих проверок: **NOT_RUN**.

- **T07+**: Viewer читает aged snapshot; именованный оператор в пределах допуска проходит admission в fake executor.
- **T07−**: Допустимый Host/loopback без identity, неверный Origin, тело не-object или просроченный grant не создают ни одной команды.
- **Что сохранить:** Решение на уровне broker и счётчик фактических эффектов, не только HTTP-код.

### T08

**HOST-08 · Один управляющий writer** — I2/I3. Статус обеих проверок: **NOT_RUN**.

- **T08+**: Два повтора одного разрешённого intent дают один эффект и ссылку на один результат.
- **T08−**: После revoke/expiry или смены поколения потерявший право worker не применяет действие; другой payload с тем же ключом отклоняется.
- **Что сохранить:** Синтетическая двухпроцессная трасса с operation ID, epoch, effect count и postcondition.

### T09

**HOST-09 · Управляемые BLUE/GREEN** — I1/I3. Статус обеих проверок: **NOT_RUN**.

- **T09+**: На реплике кандидат готов при нуле обычного трафика; после promote ответы относятся к ожидаемому digest.
- **T09−**: Сбой после reload/post-promote возвращает доказанный прежний маршрут либо quarantine; API не сообщает ложный rollback PASS.
- **Что сохранить:** Сопоставление disk/running/slot/digest до и после в обе стороны.

### T10

**HOST-10 · Совместимая shared PostgreSQL** — I4/I5. Статус обеих проверок: **NOT_RUN**.

- **T10+**: На disposable PG оба прохода фиксируются отдельно; старая и новая версии могут читать и писать совместимые данные на S1.
- **T10−**: Неизвестный digest/target, отсутствие backup или несовместимый backfill блокирует shared DB; частичный commit → reconcile без слепого повтора.
- **Что сохранить:** A/S0→A/S1→B/S1→A/S1, SQL manifest, schema/data invariants, два результата и recovery class.

### T11

**HOST-11 · Ограничение ресурсов** — I5. Статус обеих проверок: **NOT_RUN**.

- **T11+**: На согласованной нагрузке остаются заданные резервы, readiness и latency в пределах утверждённого SLO.
- **T11−**: При недостатке места/памяти новый build/restore/VC job не стартует; работающий слот не очищается ради места.
- **Что сохранить:** Admission calculation, peak usage/pressure, OOM/очередь и сохранность работающего слота.

### T12

**HOST-12 · Наблюдаемость и сигналы готовности** — I1/I3. Статус обеих проверок: **NOT_RUN**.

- **T12+**: Известная синтетическая деградация вызывает alert и указывает source/generation/time, без ложного зелёного статуса.
- **T12−**: Отключённый collector или stale cache не заменяет свежий promote gate. Наблюдение не обладает командным каналом.
- **Что сохранить:** Измеренная давность/доставка alert, отдельные health и readiness receipts.

### T13

**HOST-13 · Журналы трёх назначений** — I1/I2. Статус обеих проверок: **NOT_RUN**.

- **T13+**: Для одной операции есть связная цепочка intent→effect→verification по operation ID; отказ виден даже при подавлении шума polling.
- **T13−**: Если durable intent недоступен — 0 новых эффектов; отказ после эффекта → UNKNOWN, не новый запуск. В журналах нет canary и raw inspect.
- **Что сохранить:** Фрагмент allowlist-журнала, контроль retention и разрешений, hash evidence.

### T14

**HOST-14 · Резервная копия за пределами общей точки отказа** — I4. Статус обеих проверок: **NOT_RUN**.

- **T14+**: Копия читается и проходит manifest; журнальная цепочка покрывает согласованную точку, copy/source физически разделены.
- **T14−**: Потерянный элемент цепочки, отсутствующий ключ recovery или копия только на том же физическом диске не допускают claim о DR от потери ПК.
- **Что сохранить:** Классы backup, время, failure domains, manifest, доступность recovery material без его раскрытия.

### T15

**HOST-15 · Восстановление доказывается отдельно** — I4. Статус обеих проверок: **NOT_RUN**.

- **T15+**: На реплике выполнен cold start, согласованы данные/версии/права, бизнес-контроль и RPO/RTO измерены.
- **T15−**: Повреждённая копия, старое разрешение или несовместимый active binary не открывают трафик. Исходная DB не меняется.
- **Что сохранить:** Независимый restore receipt с измеренными потерями, длительностью и решением go/no-go.

### T16

**HOST-16 · Запуск после перезагрузки** — I3/I4/I5. Статус обеих проверок: **NOT_RUN**.

- **T16+**: Лабораторный cold boot без ручной сборки восстанавливает известный релиз, private PG, gateway и read-проекцию в заданном порядке.
- **T16−**: При незавершённой операции/неверном mount/отсутствии ключа — degraded read-only или quarantine; нет fallback и повторной мутации.
- **Что сохранить:** Timeline от host/guest start до readiness, restart counters и проверка отсутствия новых writes-команд.

### T17

**HOST-17 · Агент не является оператором хостинга** — I2/I5. Статус обеих проверок: **NOT_RUN**.

- **T17+**: Одобренный оператор начинает ровно один узкий rollout; агент может предложить изменение и прочитать только разрешённую проекцию.
- **T17−**: Тот же артефакт без live approval, AI suggestion или VC lease не запускают deploy, SQL, команды панели или выдачу прав.
- **Что сохранить:** Аттестация отсутствия capability и журнал отказа без секретов или поддельного approval.

### T18

**HOST-18 · Размещение и классификация данных** — I4/I5 и #823. Статус обеих проверок: **NOT_RUN**.

- **T18+**: Будущий cloud reviewer связывает разрешённые region/folder, ресурсы и средства хранения с подтверждениями провайдера и owner decision.
- **T18−**: Неизвестный регион бэкапа, policy exception или чувствительные данные в fixture блокируют публикацию/перенос.
- **Что сохранить:** Карта размещения без resource secrets и отдельный legal/owner review; не юридическое заключение.

### T19

**HOST-19 · Bootstrap не является upgrade** — I4/I5. Статус обеих проверок: **NOT_RUN**.

- **T19+**: Fresh install на новой fixture создаёт свои ресурсы; upgrade существующей реплики сохраняет PG volume, ключи и active до отдельного promote.
- **T19−**: Попытка применить bootstrap к непустой или неоднозначной цели блокируется до удаления/инициализации.
- **Что сохранить:** Наборы ресурсов до/после и результат negative admission с effect count=0.

### T20

**HOST-20 · Согласованные credentials и запрет возрождения отозванных прав** — I2/I3/I4. Статус обеих проверок: **NOT_RUN**.

- **T20+**: При синтетической rotation новый grant работает, старый отклонён; после перезапуска версия в broker и gateway согласована.
- **T20−**: Сбой на границе активации или восстановление старого снимка не возрождает старый доступ. При неизвестности команды заблокированы до recovery.
- **Что сохранить:** Operation ID, непрозрачные generation refs и два postconditions без значений токенов.

## Дополнения R1

Идентификаторы R01–R09 относятся к редакции R1 стандарта, а не к прежней нумерации тестов выпуска I5. G1 для будущего I1a — [граница gateway/upstream](README.md#последовательность-внедрения). Не объединять его с G2/G3 и O1–O3 (read/admission), A1–A6 (admission), P1–P3 (routing/credentials), D1–D4 и B1–B2 (shared DB/recovery), R1–R3 (release/upgrade) или L1 (отдельная Ollama Connectivity).

### R01

QA-HOST-01 · **NOT_RUN**.

- **R01+**: Synthetic SDK с bounded allowlist отправляет метрики и redacted spans только в local storage; counters и loss/lag видны; независимая команда получает durable audit receipt.
- **R01−**: Отключить telemetry sink в fixture: product операции продолжаются, память/очередь ограничены, export OFF и нет egress. Отключить audit: новая control operation denied, effect=0. Запрещённые поля, включая canary prompt/coords/message/token, не входят даже в spool.
- **Receipt:** Producer latency, max queue/RSS/disk, drops, egress count, 0 forbidden fields и effect count.

### R02

QA-HOST-01 · **NOT_RUN**.

- **R02+**: Synthetic order/offer/select и разрешённые переходы дают согласованный rollup по фазам; n/coverage/окно видны.
- **R02−**: Повтор/потерянный ACK/запоздавшая запись не дублируют факт. UI skip, sent, outbox source, пустой estimator и stale collector не превращаются в server skip, delivery, цену toll, координату или зелёный SLO.
- **Receipt:** Сверка с oracle доменных fixture-транзакций и отдельной client cohort; ноль новых статусов/endpoints.

### R03

QA-HOST-02 · **NOT_RUN**.

- **R03+**: На отдельно утверждённом disposable target доказать нулевой обычный трафик у B, затем явный switch A→B и проверенный возврат на совместимый A.
- **R03−**: Cold start/504, suspend с потерей соединения, пустая FS, два instances/рестарт после эффекта → не повторять mutation, UNKNOWN/reconcile; background timer не считать надёжным worker.
- **Receipt:** Generation/digest, traffic counts, retry dedup, postconditions; local fake и real cloud receipts строго раздельны.

### R04

QA-HOST-03 · **NOT_RUN**.

- **R04+**: Фиксированная команда, scoped invoker/migrator, тот же candidate digest; два authorized прохода, exit header 0, journal и фактические A/S1+B/S1 согласованы.
- **R04−**: 200 с ненулевым/отсутствующим заголовком, 0 при неверной схеме, конкурентный второй instance/повтор ID и исчезновение ACK не дают PASS/повторный SQL.
- **Receipt:** Target, два distinct phase IDs, hashes SQL, observed schema/data verdict, execution count и recovery decision.

### R05

QA-HOST-04 · **NOT_RUN**.

- **R05+**: Новая secret version на отдельной synthetic revision, минимальные права и наблюдаемый новый grant; старый после утверждённой границы недействителен.
- **R05−**: Только отзыв IAM роли, ещё доступный cache в 5-min окне или возврат старой revision не считаются немедленным revoke. Без post-check — quarantine; payload не логировать.
- **Receipt:** Version/generation refs, timestamps, положительный/отрицательный результат и решение по Preview; без secret values.

### R06

QA-HOST-05 · **NOT_RUN**.

- **R06+**: На отдельно одобренном образе согласовать provenance, SBOM, scanner coverage, результат и QA с одним digest.
- **R06−**: Повтор tag с иным digest, SBOM-only ОС, language coverage без допуска, устаревший отчёт, High/Critical без действующего exception → HOLD.
- **Receipt:** Digest graph, expiry, coverage/NOT_SCANNED, redacted risk disposition; scan только с paid GO.

### R07

QA-HOST-06 · **NOT_RUN**.

- **R07+**: Synthetic budget threshold уведомляет владельца; новый job допускается лишь при достаточных hard limits, quota и явном paid grant.
- **R07−**: Budget notification не выключает active, quotas не разрешают расходы, неизвестный headroom или чужой ceiling отклоняет новую работу.
- **Receipt:** Пять независимых решений, адресат/время уведомления, 0 непредвиденных effects.

### R08

QA-HOST-07 · **NOT_RUN**.

- **R08+**: Проверить все 17 строк AI matrix на isolated fake targets: typed trusted goal → authenticated delegate → Guardian → один разрешённый effect → independent receipt.
- **R08−**: Устаревший epoch, peer replay, изменённый args digest, утрата audit/STOP, недоверенный prompt, экзамен Academy или доступ к gateway без target grant не дают effect; rollback не оживляет revoke.
- **Receipt:** Per-case decision, resource counters, before/after generations, independent oracle; без настоящих prompt и credentials.

### R09

SUPP-OS · **NOT_RUN**.

- **R09+**: В отдельной авторизованной cloud QA проверить pinned OpenTofu и disposable backend: exactly one lock holder, conditional create/update, корректный owner unlock и cleanup.
- **R09−**: При гонке двух writers, потерянном ACK, stale ETag/owner или прерванном unlock отказ не портит state; не разрешать платный/durable backend на основании HTTP reference.
- **Receipt:** Version/config hash, два изолированных requester, observed effects и recovery; #823 не изменён.
