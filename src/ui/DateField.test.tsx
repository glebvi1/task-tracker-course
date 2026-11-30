import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { DateField, onlyForTesting as dateField } from "./DateField.tsx";

const { place } = dateField;

describe(DateField, () => {
  it("безопасно рендерится на сервере в закрытом состоянии", () => {
    const markup = renderToStaticMarkup(
      <DateField value={null} onChange={function noop() {}} />,
    );

    expect(markup).toContain("не задано");
    expect(markup).not.toContain("Предыдущий месяц");
  });
});

describe(place, () => {
  it("раскрывает календарь вниз и вправо, когда он помещается", () => {
    expect(
      place(
        { top: 100, bottom: 136, left: 20, right: 120 },
        { width: 800, height: 600 },
      ),
    ).toStrictEqual({ top: 142, left: 20 });
  });

  it("прижимает календарь вверх и к правой кромке у края окна", () => {
    expect(
      place(
        { top: 500, bottom: 536, left: 700, right: 800 },
        { width: 800, height: 600 },
      ),
    ).toStrictEqual({ bottom: 104, right: 0 });
  });
});
