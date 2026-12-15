import { expect, it } from "vitest";
import * as ui from "./index.js";

it("exports the chat component and the navigation card", () => {
  expect(Object.keys(ui)).toEqual(["AssistantChat", "AssistantNavigationCard"]);
});
