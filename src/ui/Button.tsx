import type { ButtonHTMLAttributes, JSX } from "react";

import styles from "./Button.module.scss";

type Variant = "primary" | "secondary" | "ghost" | "danger";

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  block?: boolean;
}

export function Button({
  variant = "secondary",
  block = false,
  className,
  type = "button",
  ...rest
}: ButtonProps): JSX.Element {
  const cls = [styles[variant], block ? styles._block : "", className]
    .filter(Boolean)
    .join(" ");
  return <button className={cls} type={type} {...rest} />;
}
