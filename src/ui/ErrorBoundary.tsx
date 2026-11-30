import { Component, type ErrorInfo, type ReactNode } from "react";

import styles from "./ErrorBoundary.module.scss";

// Глобальный перехватчик сбоев рендера: вместо белого экрана — понятное сообщение и
// возврат на главную. Технические подробности уходят в консоль, а не пользователю.

interface State {
  failed: boolean;
}

export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("сбой интерфейса:", error, info.componentStack);
  }

  render(): ReactNode {
    if (!this.state.failed) {
      return this.props.children;
    }
    return (
      <div className={styles.root}>
        <div className={styles.card}>
          <div className={styles.title}>Экран не отрисовался</div>
          <p className={styles.text}>
            Что-то пошло не так при отображении. Обновите страницу — обычно
            этого хватает. Данные на сервере не пострадали.
          </p>
          <button
            className={styles.button}
            type="button"
            onClick={() => {
              window.location.assign("/");
            }}
          >
            На главную
          </button>
        </div>
      </div>
    );
  }
}
