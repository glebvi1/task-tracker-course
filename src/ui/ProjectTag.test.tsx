import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ProjectTag } from "./ProjectTag.tsx";

describe(ProjectTag, () => {
  it("оставляет цвет в оформлении и держит текст контрастным", () => {
    const markup = renderToStaticMarkup(
      <ProjectTag id="79d8e8597e5b" name="Трекер" />,
    );

    expect(markup).toContain("background:#f9731633");
    expect(markup).toContain("color:#eef9ff");
  });

  it("рисует служебный проект серым", () => {
    const markup = renderToStaticMarkup(
      <ProjectTag id="calendar" name="Календарь" system />,
    );

    expect(markup).toContain("background:#6b718033");
    expect(markup).not.toContain("background:#f9731633");
  });
});
