import { describe, expect, test } from "bun:test";
import {
  FIT_MARGIN,
  MIN_ZOOM,
  READABLE_ZOOM,
  areaOffsets,
  boundsInView,
  boundsShow,
  canvasToScene,
  canvasUiFrom,
  centreOn,
  createCanvasUiStore,
  elementAt,
  elementPoint,
  fitViewport,
  followArea,
  islandTool,
  nativeTool,
  overview,
  pinScenePoint,
  sceneToCanvas,
  zoomViewport,
  type CanvasArea,
  type CanvasViewport,
  type FitMargin,
} from "./canvasView";

/** Where a scene point lands on the canvas. */
const onScreen = (view: CanvasViewport, x: number, y: number) => ({ x: (x + view.scrollX) * view.zoom, y: (y + view.scrollY) * view.zoom });

// A 1440 by 900 canvas with the side panel's 280 and the top line's 60 covering it.
const area: CanvasArea = { left: 280, top: 60, width: 1160, height: 840 };

test("overview fits very wide drawings even after rotating to portrait", () => {
  for (const [width, height] of [[390, 844], [844, 390]]) {
    const view = overview([-1000, 0, 4100, 380], { left: 0, top: 0, width, height })!
    expect(onScreen(view, -1000, 0).x).toBeCloseTo(16)
    expect(onScreen(view, 4100, 380).x).toBeCloseTo(width - 16)
    expect(onScreen(view, 1550, 190).y).toBeCloseTo(height / 2)
  }
})

describe("fitViewport", () => {
  test("centres a small scene in the visible area at 100%", () => {
    const view = fitViewport([100, 100, 300, 200], area)!;
    expect(view.zoom).toBe(1);
    expect(onScreen(view, 200, 150)).toEqual({ x: 280 + 580, y: 60 + 420 });
  });

  test("fits a scene wider than the area inside it, clear of the islands, its middle in the middle", () => {
    // C5's drawing: 1300 wide, beside the side panel.
    const view = fitViewport([120, 170, 1420, 740], area)!;
    expect(view.zoom).toBeCloseTo((1160 - 2 * FIT_MARGIN.default.x) / 1300);
    expect(onScreen(view, 770, 455).x).toBeCloseTo(280 + 580);
    expect(onScreen(view, 770, 455).y).toBeCloseTo(60 + 420);
    expect(onScreen(view, 120, 170).x).toBeCloseTo(280 + FIT_MARGIN.default.x);
    expect(onScreen(view, 1420, 740).x).toBeCloseTo(1440 - FIT_MARGIN.default.x);
    // The whole window (focus mode) has room for it at 100%.
    expect(fitViewport([120, 170, 1420, 740], { left: 0, top: 0, width: 1440, height: 900 })!.zoom).toBe(1);
  });

  test("shows all of a scene that is small to read once fitted, on a computer and on a phone", () => {
    const bounds = [-200, 50, 2800, 2050] as const;
    const phone: CanvasArea = { left: 0, top: 0, width: 390, height: 844 };
    for (const [place, margin] of [[area, FIT_MARGIN.default], [phone, FIT_MARGIN.touch]] as const) {
      const view = fitViewport(bounds, place, margin)!;
      expect(view.zoom).toBeLessThan(READABLE_ZOOM);
      expect(boundsInView(bounds, view, place, { x: margin.x - 0.01, y: margin.y - 0.01 } as FitMargin)).toBe(true);
      expect(onScreen(view, 1300, 1050).x).toBeCloseTo(place.left + place.width / 2);
      expect(onScreen(view, 1300, 1050).y).toBeCloseTo(place.top + place.height / 2);
    }
  });

  test("starts at the top left corner of a scene that does not fit at the smallest zoom", () => {
    const view = fitViewport([1000, 2000, 41_000, 2400], area)!;
    expect(view.zoom).toBe(MIN_ZOOM);
    expect(onScreen(view, 1000, 2000).x).toBeCloseTo(area.left + FIT_MARGIN.default.x);
    // It fits from top to bottom, so it stays in the middle that way.
    expect(onScreen(view, 1000, 2200).y).toBeCloseTo(480);
  });

  test("the three boxes of the starter sketch fit at opening on phones", () => {
    for (const width of [360, 390, 393, 420, 440]) {
      const phone = { left: 0, top: 0, width, height: 852 };
      const view = fitViewport([0, 0, 800, 90], phone, FIT_MARGIN.touch)!;
      expect(view.zoom).toBeGreaterThanOrEqual(0.4);
      expect(onScreen(view, 0, 0).x).toBeCloseTo(16);
      expect(onScreen(view, 800, 90).x).toBeCloseTo(width - 16);
      expect(onScreen(view, 400, 45).y).toBeCloseTo(426);
    }
  });

  test("explicit Fit shows both ends of a wide drawing on a phone", () => {
    const phone = { left: 0, top: 0, width: 390, height: 844 };
    const view = fitViewport([120, 170, 1420, 740], phone, FIT_MARGIN.touch)!;
    expect(view.zoom).toBeLessThan(READABLE_ZOOM);
    expect(onScreen(view, 120, 170).x).toBeCloseTo(16);
    expect(onScreen(view, 1420, 740).x).toBeCloseTo(374);
  });

  test("has nothing to open into when the canvas is hidden", () => {
    expect(fitViewport([0, 0, 10, 10], { left: 0, top: 0, width: 0, height: 0 })).toBeNull();
  });
});

describe("boundsShow", () => {
  test("tells a view with some of the scene in it from one with none", () => {
    const view: CanvasViewport = { zoom: 1, scrollX: 0, scrollY: 0 };
    expect(boundsShow([0, 0, 300, 100], view, area)).toBe(true);
    // Only under the side panel, or only past the far edge.
    expect(boundsShow([0, 0, 280, 900], view, area)).toBe(false);
    expect(boundsShow([1440, 100, 1500, 200], view, area)).toBe(false);
    expect(boundsShow([-5000, -5000, 5000, 5000], view, area)).toBe(true);
  });
});

describe("followArea", () => {
  test("keeps the scene point at the area's middle there when the side panel and top line go (focus mode) and come back", () => {
    const full: CanvasArea = { left: 0, top: 0, width: 1440, height: 900 };
    const start: CanvasViewport = { zoom: 0.5, scrollX: 300, scrollY: -20 };
    const middle = { x: (860 / start.zoom) - start.scrollX, y: (480 / start.zoom) - start.scrollY };
    const focused = followArea(start, area, full);
    expect(focused.zoom).toBe(0.5);
    expect(onScreen(focused, middle.x, middle.y)).toEqual({ x: 720, y: 450 });
    const back = followArea(focused, full, area);
    expect(back.scrollX).toBeCloseTo(start.scrollX);
    expect(back.scrollY).toBeCloseTo(start.scrollY);
  });
});

describe("zoomViewport", () => {
  test("keeps the scene point at the area's centre in place, within Excalidraw's limits", () => {
    const start: CanvasViewport = { zoom: 1, scrollX: -40, scrollY: 25 };
    const before = { x: 280 + 580 - start.scrollX, y: 60 + 420 - start.scrollY };
    const zoomed = zoomViewport(start, area, 1.5);
    expect(zoomed.zoom).toBe(1.5);
    const after = onScreen(zoomed, before.x, before.y);
    expect(after.x).toBeCloseTo(860);
    expect(after.y).toBeCloseTo(480);
    expect(zoomViewport(start, area, 0.01).zoom).toBe(0.1);
    expect(zoomViewport(start, area, 99).zoom).toBe(30);
  });
});

describe("the controls' state", () => {
  test("reads the tool, lock, zoom and selection, and names tools as the island does", () => {
    const ui = canvasUiFrom({ activeTool: { type: "freedraw", locked: true }, zoom: { value: 0.8 }, selectedElementIds: { a: true } });
    expect(ui).toEqual({ tool: "freedraw", locked: true, zoom: 0.8, selected: true, single: "a", elementMenu: null });
    expect(islandTool("freedraw")).toBe("draw");
    expect(islandTool("selection")).toBe("select");
    expect(islandTool("frame")).toBe("frame");
    expect(nativeTool("select")).toBe("selection");
    expect(nativeTool("rectangle")).toBe("rectangle");
  });

  test("tells listeners only about real changes", () => {
    const store = createCanvasUiStore();
    let calls = 0;
    store.subscribe(() => {
      calls += 1;
    });
    const first = store.get();
    store.set({ ...first });
    expect(calls).toBe(0);
    expect(store.get()).toBe(first);
    store.set({ ...first, zoom: 2 });
    expect(calls).toBe(1);
    expect(store.get().zoom).toBe(2);
  });
});

describe("comments on elements", () => {
  const base = { activeTool: { type: "selection", locked: false }, zoom: { value: 1 } };

  test("one element selected is the one Comment is for; several, or none, is none", () => {
    expect(canvasUiFrom({ ...base, selectedElementIds: { a: true } }).single).toBe("a");
    expect(canvasUiFrom({ ...base, selectedElementIds: { a: true, b: true } }).single).toBeNull();
    expect(canvasUiFrom({ ...base, selectedElementIds: {} }).single).toBeNull();
  });

  test("Excalidraw's menu for an element is told apart from the canvas's", () => {
    const element = { left: 40, top: 60, items: ["separator", { name: "cut" }, { name: "copy" }] };
    const canvas = { left: 40, top: 60, items: [{ name: "paste" }, { name: "copyAsPng" }] };
    expect(canvasUiFrom({ ...base, selectedElementIds: { a: true }, contextMenu: element }).elementMenu).toEqual({ left: 40, top: 60, elementId: "a" });
    expect(canvasUiFrom({ ...base, selectedElementIds: {}, contextMenu: canvas }).elementMenu).toBeNull();
    expect(canvasUiFrom({ ...base, selectedElementIds: {}, contextMenu: null }).elementMenu).toBeNull();
  });

  test("the menu stays for the element it opened on when the selection goes (view mode), and a new menu takes the selection again", () => {
    const menu = { left: 40, top: 60, items: [{ name: "copy" }, { name: "copyAsPng" }] };
    const opened = canvasUiFrom({ ...base, selectedElementIds: { a: true }, contextMenu: menu });
    const released = canvasUiFrom({ ...base, selectedElementIds: {}, contextMenu: menu }, opened);
    expect(released.single).toBeNull();
    expect(released.elementMenu).toEqual({ left: 40, top: 60, elementId: "a" });
    expect(canvasUiFrom({ ...base, selectedElementIds: {}, contextMenu: { ...menu, left: 90 } }, released).elementMenu).toEqual({ left: 90, top: 60, elementId: null });
    // Several selected: the menu is for none of them.
    expect(canvasUiFrom({ ...base, selectedElementIds: { a: true, b: true }, contextMenu: { ...menu, top: 10 } }, released).elementMenu?.elementId).toBeNull();
  });

  test("a click in view mode picks the top element under it, a label's shape, and a frame only around empty space", () => {
    const elements = [
      { id: "frame", type: "frame", x: 0, y: 0, width: 1000, height: 1000 },
      { id: "box", type: "rectangle", x: 100, y: 100, width: 200, height: 100 },
      { id: "label", type: "text", x: 150, y: 140, width: 100, height: 20, containerId: "box" },
      { id: "over", type: "ellipse", x: 250, y: 150, width: 100, height: 100 },
      { id: "gone", type: "rectangle", x: 600, y: 600, width: 50, height: 50, isDeleted: true },
      { id: "line", type: "line", x: 400, y: 400, width: 100, height: 0, points: [[0, 0], [100, 0]] as [number, number][] },
    ];
    expect(elementAt(elements, { x: 120, y: 120 })).toBe("box");
    expect(elementAt(elements, { x: 200, y: 150 })).toBe("box");
    expect(elementAt(elements, { x: 280, y: 180 })).toBe("over");
    expect(elementAt(elements, { x: 620, y: 620 })).toBe("frame");
    expect(elementAt(elements, { x: 450, y: 404 })).toBe("frame");
    expect(elementAt(elements, { x: 450, y: 404 }, 6)).toBe("line");
    expect(elementAt(elements, { x: 2000, y: 2000 })).toBeNull();
    // A shape turned a quarter about its middle (200, 150) covers 150..250 across and 50..250 down.
    expect(elementAt([{ id: "turned", x: 100, y: 100, width: 200, height: 100, angle: Math.PI / 2 }], { x: 200, y: 60 })).toBe("turned");
    expect(elementAt([{ id: "turned", x: 100, y: 100, width: 200, height: 100, angle: Math.PI / 2 }], { x: 110, y: 150 })).toBeNull();
  });

  const box = { x: 100, y: 50, width: 200, height: 100 };

  test("a pin marks an element's top-right corner, or its spot, and turns with it", () => {
    expect(pinScenePoint(box)).toEqual({ x: 300, y: 50 });
    expect(pinScenePoint(box, { x: 0.25, y: 0.5 })).toEqual({ x: 150, y: 100 });
    // Turned a quarter clockwise about its middle (200, 100): the top-right corner goes to the bottom right.
    const turned = pinScenePoint({ ...box, angle: Math.PI / 2 });
    expect(turned.x).toBeCloseTo(250);
    expect(turned.y).toBeCloseTo(200);
    // A line's box is the one around its points.
    expect(pinScenePoint({ x: 10, y: 10, width: 0, height: 0, points: [[0, 0], [-20, 40]] })).toEqual({ x: 10, y: 10 });
  });

  test("a spot on an element is kept as fractions of its box, found again after it moves or turns", () => {
    expect(elementPoint(box, { x: 150, y: 100 })).toEqual({ x: 0.25, y: 0.5 });
    expect(elementPoint(box, { x: 99, y: 100 })).toBeNull();
    const turned = { ...box, angle: 0.6 };
    const spot = pinScenePoint(turned, { x: 0.3, y: 0.8 });
    expect(elementPoint(turned, spot)).toEqual({ x: 0.3, y: 0.8 });
    const moved = { ...turned, x: 400 };
    const after = pinScenePoint(moved, { x: 0.3, y: 0.8 });
    expect(after.x - spot.x).toBeCloseTo(300);
    expect(after.y).toBeCloseTo(spot.y);
  });

  test("scene points go to the screen and back through the viewport", () => {
    const view: CanvasViewport = { zoom: 2, scrollX: -50, scrollY: 10 };
    expect(sceneToCanvas({ x: 100, y: 20 }, view)).toEqual({ x: 100, y: 60 });
    expect(canvasToScene({ x: 100, y: 60 }, view)).toEqual({ x: 100, y: 20 });
    const centred = centreOn(view, area, { x: 300, y: 400 });
    expect(sceneToCanvas({ x: 300, y: 400 }, centred)).toEqual({ x: 280 + 580, y: 60 + 420 });
    expect(centred.zoom).toBe(2);
  });
});

describe("following elements that arrive", () => {
  test("a scene extent is in view only when all of it is in the area, clear of the islands", () => {
    const view: CanvasViewport = { zoom: 1, scrollX: 0, scrollY: 0 };
    const margin = FIT_MARGIN.default;
    expect(boundsInView([400, 200, 600, 300], view, area, margin)).toBe(true);
    expect(boundsInView([280 + 32, 60 + 72, 1440 - 32, 900 - 72], view, area, margin)).toBe(true);
    // Under the side panel, past the right edge, under the bottom island, or far away.
    expect(boundsInView([200, 200, 400, 300], view, area, margin)).toBe(false);
    expect(boundsInView([1300, 200, 1500, 300], view, area, margin)).toBe(false);
    expect(boundsInView([400, 800, 600, 860], view, area, margin)).toBe(false);
    expect(boundsInView([3000, 400, 3200, 500], view, area, margin)).toBe(false);
    // Where the view is scrolled and zoomed to.
    expect(boundsInView([3000, 400, 3200, 500], { zoom: 0.5, scrollX: -2000, scrollY: 0 }, area, margin)).toBe(true);
  });

  test("the area less the margin is what the offsets in from the canvas's edges leave", () => {
    expect(areaOffsets({ width: 1440, height: 900 }, area, FIT_MARGIN.default)).toEqual({ left: 312, top: 132, right: 32, bottom: 72 });
  });
});
