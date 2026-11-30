import { type JSX, useCallback, useEffect, useState } from "react";

import * as api from "#src/api/client.ts";
import { ROLE_SLOTS } from "#src/domain/model.ts";
import { Button } from "#src/ui/Button.tsx";
import { Checkbox } from "#src/ui/Checkbox.tsx";
import { PageHead } from "#src/ui/PageHead.tsx";
import { Pick } from "#src/ui/Pick.tsx";
import { Failure, Loading } from "#src/ui/State.tsx";

import styles from "./Mentor.module.scss";

interface Draft {
  name: string;
  persona: string;
  enabled: boolean;
}

const BLANK: Draft = { name: "", persona: "", enabled: false };

const HINTS: readonly string[] = [
  "старший брат, который просто раскладывает по-человечески, что происходит",
  "Лонли Локли: спокойно, точно, без лишних слов",
  "сэр Джуффин Халли: с иронией и хитрым прищуром",
  "тренер, который не жалеет, но и не унижает",
  "своя роль",
];

// Пять ролей ментора. В промпте отчёта меняется только плашка роли — остальное постоянно,
// поэтому здесь редактируется ровно она: имя для подписи и текст самой плашки.
export function Mentor(): JSX.Element {
  const [drafts, setDrafts] = useState<readonly Draft[] | null>(null);
  const [stored, setStored] = useState<readonly Draft[] | null>(null);
  // Основная роль — свойство набора, а не роли, поэтому она живёт отдельно от черновиков:
  // её не «сохраняют», она назначается сразу и ровно одна на систему.
  const [primary, setPrimary] = useState<number | null>(null);
  const [broken, setBroken] = useState(false);
  const [busy, setBusy] = useState<number | null>(null);

  const load = useCallback(async () => {
    setBroken(false);
    try {
      const roles = await api.roles();
      const next = ROLE_SLOTS.map((slot) => {
        const found = roles.find((r) => r.slot === slot);
        return found === undefined
          ? BLANK
          : {
              name: found.name,
              persona: found.persona,
              enabled: found.enabled,
            };
      });
      setDrafts(next);
      setStored(next);
      setPrimary(roles.find((r) => r.primary)?.slot ?? null);
    } catch {
      setBroken(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  function edit(index: number, patch: Partial<Draft>): void {
    setDrafts((current) =>
      current === null
        ? current
        : current.map((d, i) => (i === index ? { ...d, ...patch } : d)),
    );
  }

  function save(index: number, slot: number): void {
    const draft = drafts?.[index];
    if (draft === undefined) {
      return;
    }
    setBusy(slot);
    void (async () => {
      try {
        await api.saveRole(slot, draft);
        setStored((current) =>
          current === null
            ? current
            : current.map((d, i) => (i === index ? draft : d)),
        );
      } catch {
        setBroken(true);
      } finally {
        setBusy(null);
      }
    })();
  }

  function makePrimary(slot: number): void {
    // Снять «основную», не назначив другую, нельзя: роль ровно одна на систему, и повторный
    // клик по уже основной ничего не значит.
    if (primary === slot) {
      return;
    }
    void (async () => {
      try {
        const saved = await api.makeRolePrimary(slot);
        // Флаг с прежней роли снимает сервер, поэтому достаточно запомнить ту, что он
        // вернул. Перечитывать весь список нельзя: в полях могут лежать несохранённые
        // правки, и назначение основной роли молча стирало бы их.
        setPrimary(saved.slot);
      } catch {
        setBroken(true);
      }
    })();
  }

  return (
    <>
      <PageHead
        hint="разбор в отчёте пишет одна из ролей: чаще всего основная, иногда — любая другая включённая"
        title="Ментор"
      />

      <p className={styles.about}>
        Роль меняет только тон разбора: план/факт в отчёте считается кодом и от
        неё не зависит. Выключенная роль в жеребьёвке не участвует.
      </p>

      {drafts !== null && drafts.every((d) => !d.enabled) && (
        <div className={styles.warning} role="status">
          Ни одна роль не включена — отчёты будут приходить без разбора, только
          сухой план/факт.
        </div>
      )}

      {broken && (
        <div className={styles.broken}>
          <Failure
            text="Роли не загрузились"
            onRetry={() => {
              void load();
            }}
          />
        </div>
      )}

      {drafts === null ? (
        !broken && <Loading rows={5} />
      ) : (
        <div className={styles.slots}>
          {ROLE_SLOTS.map((slot, i) => {
            const draft = drafts[i] ?? BLANK;
            const saved = stored?.[i] ?? BLANK;
            const dirty =
              draft.name !== saved.name ||
              draft.persona !== saved.persona ||
              draft.enabled !== saved.enabled;
            const cls = [
              styles.slot,
              draft.enabled ? styles._on : styles._off,
              primary === slot ? styles._primary : "",
            ]
              .filter(Boolean)
              .join(" ");
            return (
              <section key={slot} className={cls}>
                <div className={styles.slotHead}>
                  <span className={styles.number}>{slot}</span>
                  <input
                    className={styles.name}
                    placeholder="Имя роли"
                    value={draft.name}
                    onChange={(e) => {
                      edit(i, { name: e.target.value });
                    }}
                  />
                  {/* Тумблер решает ровно один вопрос: попадёт ли роль в жеребьёвку перед
                      отчётом. Подпись говорит это прямо — «включена» было непонятно. */}
                  <span className={styles.toggle}>
                    <Checkbox
                      checked={draft.enabled}
                      title={
                        draft.enabled
                          ? "Убрать роль из жеребьёвки"
                          : "Вернуть роль в жеребьёвку"
                      }
                      onToggle={() => {
                        edit(i, { enabled: !draft.enabled });
                      }}
                    />
                    {draft.enabled ? "участвует в отчётах" : "не участвует"}
                  </span>
                </div>
                <textarea
                  className={styles.persona}
                  placeholder={`Плашка роли — например, ${HINTS[i] ?? "своя роль"}`}
                  rows={4}
                  value={draft.persona}
                  onChange={(e) => {
                    edit(i, { persona: e.target.value });
                  }}
                />
                <div className={styles.slotFoot}>
                  {/* Круглый маркер, а не галочка: квадрат в этой системе означает
                      «включено», а здесь выбирают одну роль из пяти. */}
                  <span className={styles.primary}>
                    <Pick
                      checked={primary === slot}
                      title={
                        primary === slot
                          ? "Это основная роль"
                          : "Сделать основной ролью"
                      }
                      onToggle={() => {
                        makePrimary(slot);
                      }}
                    />
                    {primary === slot
                      ? "основная — её голосом приходят две трети разборов"
                      : "сделать основной"}
                  </span>
                  <Button
                    disabled={!dirty || busy === slot}
                    variant={dirty ? "primary" : "secondary"}
                    onClick={() => {
                      save(i, slot);
                    }}
                  >
                    {busy === slot
                      ? "Сохраняем"
                      : dirty
                        ? "Сохранить"
                        : "Сохранено"}
                  </Button>
                </div>
              </section>
            );
          })}
        </div>
      )}
    </>
  );
}
