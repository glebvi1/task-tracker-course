import { useCallback, useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";

import { newId } from "#src/listen/hub.ts";

// «Назад» сначала закрывает открытую шторку или меню. Каждый такой слой кладёт в историю
// запись с тем же адресом и своей меткой в `state`; системный жест «назад» снимает запись, и
// слой, не найдя своей метки, закрывается. Закрытие изнутри (крестик, свайп, выбор пункта)
// идёт через ту же историю — иначе после закрытия «назад» сработал бы вхолостую.
//
// Метки лежат стеком: меню внутри шторки добавляет свою поверх, и шторка не принимает это за
// своё закрытие.

interface Token {
  id: string;
  /** Запись с меткой уже стала текущей: только после этого её исчезновение — закрытие. */
  arrived: boolean;
}

export function useBackLayer(open: boolean, onClosed: () => void): () => void {
  const location = useLocation();
  const navigate = useNavigate();
  const tokenRef = useRef<Token | null>(null);
  const closedRef = useRef(onClosed);

  useEffect(() => {
    closedRef.current = onClosed;
  }, [onClosed]);

  useEffect(() => {
    if (!open) {
      tokenRef.current = null;
      return;
    }
    if (tokenRef.current !== null) {
      return;
    }
    const mine: Token = { id: newId(), arrived: false };
    tokenRef.current = mine;
    void navigate(`${location.pathname}${location.search}`, {
      state: {
        ...recordOf(location.state),
        layers: [...layersOf(location.state), mine.id],
      },
    });
  }, [open, location, navigate]);

  useEffect(() => {
    const mine = tokenRef.current;
    if (mine === null) {
      return;
    }
    if (layersOf(location.state).includes(mine.id)) {
      mine.arrived = true;
      return;
    }
    if (mine.arrived) {
      tokenRef.current = null;
      closedRef.current();
    }
  }, [location]);

  const locationRef = useRef(location);
  useEffect(() => {
    locationRef.current = location;
  }, [location]);

  return useCallback(() => {
    const mine = tokenRef.current;
    if (
      mine?.arrived === true &&
      layersOf(locationRef.current.state).includes(mine.id)
    ) {
      void navigate(-1);
      return;
    }
    tokenRef.current = null;
    closedRef.current();
  }, [navigate]);
}

function recordOf(state: unknown): Record<string, unknown> {
  return typeof state === "object" && state !== null ? { ...state } : {};
}

function layersOf(state: unknown): string[] {
  const { layers } = recordOf(state);
  return Array.isArray(layers)
    ? layers.filter((x): x is string => typeof x === "string")
    : [];
}

export const onlyForTesting = { layersOf };
