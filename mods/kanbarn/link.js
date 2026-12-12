// A GitHub PR link clicked in a terminal (Cmd-click on macOS, Ctrl-click elsewhere): opens in Kanbarn's reviewer when
// the layout's "PR links from terminals" option says so; otherwise Herdr opens it as usual, in the browser.
import { layoutOptions, notify } from "herdr";
import { openReview, prOf } from "./local.js";

export async function handleLink({ link }) {
  const pr = link.kind === "url" ? prOf(link.url) : null;
  if (!pr || layoutOptions()?.pr_links !== "kanbarn") return "pass";
  try {
    await openReview(pr);
  } catch (e) {
    notify({ title: "Couldn't open the reviewer", body: String(e.message ?? e), level: "error" });
  }
  return "handled";
}
