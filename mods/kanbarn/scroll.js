// A list that scrolls once it's taller than `max`, with a bar beside it.
// Not overflow_y_scrollbar(): with a maximum height it cuts the rest off and nothing scrolls.

import { div } from "gpui-kit";
import { Scrollbar } from "gpui-base";

export const scrolls = (id, max, list) => div().relative().w_full()
  .child(list.id(id).max_h(max).min_h(0).overflow_y_scroll())
  .child(Scrollbar.vertical(id).absolute().inset_0());
