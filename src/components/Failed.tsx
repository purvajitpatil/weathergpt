/** Shown when drawing the page fails, so that nobody is left with a blank page. */
import { Component, type ReactNode } from "react";
import { translator } from "../lib/i18n";
import { settings } from "../lib/store";
import { Button } from "./ui";

export class Failed extends Component<{ children: ReactNode }, { reason?: string }> {
  state: { reason?: string } = {};
  static getDerivedStateFromError(error: unknown) { return { reason: String((error as Error)?.message ?? error).slice(0, 200) }; }
  render() {
    if (this.state.reason === undefined) return this.props.children;
    const t = translator(settings().lang);
    return (
      <div role="alert" className="mx-auto mt-[20vh] max-w-md space-y-4 px-6 text-lg">
        <p>{t("pageFailed")}</p>
        <Button kind="primary" onClick={() => location.reload()}>{t("tryAgain")}</Button>
        <p className="break-words text-sm text-muted">{this.state.reason}</p>
      </div>
    );
  }
}
