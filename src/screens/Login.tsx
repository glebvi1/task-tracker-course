import { type SyntheticEvent, type JSX, useState } from "react";

import { useStore } from "#src/store/store.tsx";
import { Logo } from "#src/ui/Logo.tsx";

import styles from "./Login.module.scss";

// Вход — одно поле пароля: система однопользовательская, логина нет и быть не должно.
export function Login(): JSX.Element {
  const { login } = useStore();
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [rejected, setRejected] = useState(false);

  function onSubmit(e: SyntheticEvent): void {
    e.preventDefault();
    if (busy || password.length === 0) {
      return;
    }
    setBusy(true);
    setRejected(false);
    void (async () => {
      const ok = await login(password);
      if (!ok) {
        setRejected(true);
        setPassword("");
      }
      setBusy(false);
    })();
  }

  return (
    <div className={styles.root}>
      <form className={styles.card} onSubmit={onSubmit}>
        <div className={styles.brand}>
          <Logo />
        </div>
        <p className={styles.lead}>
          Личный трекер задач, целей и дневных записей.
        </p>
        <label className={styles.label} htmlFor="password">
          Пароль
        </label>
        <input
          className={styles.field}
          id="password"
          autoComplete="current-password"
          autoFocus
          type="password"
          value={password}
          onChange={(e) => {
            setPassword(e.target.value);
          }}
        />
        {rejected && <div className={styles.rejected}>Пароль не подошёл</div>}
        <button
          className={styles.submit}
          disabled={busy || password.length === 0}
          type="submit"
        >
          {busy ? "Проверяем" : "Войти"}
        </button>
      </form>
    </div>
  );
}
