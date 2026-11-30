import type { JSX } from "react";

import type { Day } from "#src/domain/model.ts";
import { yearStart } from "#src/domain/time.ts";

import { Goals } from "./Goals.tsx";

export function CalendarYear({ anchor }: { anchor: Day }): JSX.Element {
  return <Goals period="year" startsOn={yearStart(anchor)} />;
}
