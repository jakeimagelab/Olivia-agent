"use client";

import { useId, type ComponentPropsWithRef } from "react";
import styles from "./PhotoToolTheme.module.css";

type PhotoToolButtonProps = ComponentPropsWithRef<"button"> & {
  variant?: "primary" | "secondary" | "cancel";
  disabledReason?: string | null;
};

export function PhotoToolButton({
  variant = "secondary", disabledReason, disabled, className, type = "button",
  "aria-describedby": describedBy, ...props
}: PhotoToolButtonProps) {
  const reasonId = useId();
  const button = <button
    {...props}
    type={type}
    className={[styles.button, className].filter(Boolean).join(" ")}
    data-variant={variant}
    disabled={disabled || Boolean(disabledReason)}
    aria-describedby={disabledReason ? [describedBy, reasonId].filter(Boolean).join(" ") : describedBy}
  />;
  return disabledReason ? <span className={styles.buttonWithReason}>
    {button}
    <small id={reasonId}>{disabledReason}</small>
  </span> : button;
}
