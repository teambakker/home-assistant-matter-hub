import type { HomeAssistantEntityState } from "@home-assistant-matter-hub/common";
import type { Agent } from "@matter/main";
import { RvcCleanMode } from "@matter/main/clusters";
import { describe, expect, it } from "vitest";
import {
  buildSupportedModes,
  createCleanModeConfig,
} from "./vacuum-rvc-clean-mode-server.js";

const CLEAN = "select.clean_mode";
const SUCTION = "select.suction";
const WATER = "select.water";

const fan = ["quiet", "balanced", "turbo", "max", "max_plus", "off"];
const water = ["low", "medium", "high"];
const cleanOptions = ["vacuum", "vac_and_mop", "mop"];
const waterOptions = ["off", "mild", "standard", "intense", "extreme"];

interface Robot {
  clean?: string;
  speed?: string;
  water?: string;
  /** Options of a mapped suction select, its state is `speed` */
  suctionOptions?: string[];
  hasWaterSelect?: boolean;
}

function fixture(robot: Robot) {
  const speed = robot.speed ?? "off";
  const sent: unknown[] = [];
  const entity: HomeAssistantEntityState<{ fan_speed: string }> = {
    entity_id: "vacuum.robot",
    state: "docked",
    attributes: { fan_speed: speed },
    context: { id: "test" },
    last_changed: "2026-01-01T00:00:00Z",
    last_updated: "2026-01-01T00:00:00Z",
  };
  const states: Record<string, unknown> = {
    [CLEAN]: {
      state: robot.clean ?? "vac_and_mop",
      attributes: { options: cleanOptions },
    },
    [WATER]: {
      state: robot.water ?? "off",
      attributes: { options: waterOptions },
    },
    [SUCTION]: { state: speed, attributes: { options: robot.suctionOptions } },
  };
  const agent = {
    get: () => ({
      entityId: "vacuum.robot",
      state: {
        mapping: {
          cleaningModeEntity: CLEAN,
          mopIntensityEntity:
            robot.hasWaterSelect === false ? undefined : WATER,
          suctionLevelEntity: robot.suctionOptions ? SUCTION : undefined,
        },
      },
      callAction: (action: unknown) => sent.push(action),
    }),
    env: { get: () => ({ getState: (id: string) => states[id] }) },
  } as unknown as Agent;
  return { agent, entity, sent, states };
}

const select = (target: string, option: string) => ({
  action: "select.select_option",
  data: { option },
  target,
});
const fanSpeed = (fan_speed: string) => ({
  action: "vacuum.set_fan_speed",
  data: { fan_speed },
  target: "vacuum.robot",
});
const levelIds = (...args: Parameters<typeof buildSupportedModes>) =>
  buildSupportedModes(...args)
    .map((m) => m.mode)
    .filter((mode) => mode >= 5 && mode < 10);

describe("Vacuum & Mop levels", () => {
  const config = createCleanModeConfig(fan, water, cleanOptions);

  it("advertises Quiet, Auto and Max with both cleaning tags", () => {
    const { Vacuum, Mop, Quiet, Auto, Max } = RvcCleanMode.ModeTag;
    expect(
      buildSupportedModes(fan, water, cleanOptions)
        .filter((m) => m.mode >= 5 && m.mode < 10)
        .map((m) => [m.mode, m.label, m.modeTags.map((t) => t.value)]),
    ).toEqual([
      [5, "Vacuum & Mop Quiet", [Vacuum, Mop, Quiet]],
      [6, "Vacuum & Mop Auto", [Vacuum, Mop, Auto]],
      [7, "Vacuum & Mop Max", [Vacuum, Mop, Max]],
    ]);
  });

  it("adds none without a Vacuum & Mop option", () => {
    expect(levelIds(fan, water, ["vacuum"])).toEqual([]);
    expect(levelIds(fan, water, ["vacuum", "mop"])).toEqual([]);
  });

  it("leaves a combined-only vacuum with its water levels", () => {
    const only = ["vacuum", "vac_and_mop"];
    expect(levelIds(fan, water, only)).toEqual([]);
    const { agent, sent } = fixture({ clean: "vacuum" });
    const last = createCleanModeConfig(fan, water, only).setCleanMode(
      51,
      agent,
    );
    expect([...sent, last]).toEqual([
      select(CLEAN, "vac_and_mop"),
      select(WATER, "standard"),
    ]);
  });

  it("follows custom fan speed tags", () => {
    const { agent, sent } = fixture({ clean: "vacuum" });
    const custom = createCleanModeConfig(fan, water, cleanOptions, {
      turbo: RvcCleanMode.ModeTag.Max,
    });
    const last = custom.setCleanMode(7, agent);
    expect([...sent, last]).toEqual([
      select(CLEAN, "vac_and_mop"),
      fanSpeed("turbo"),
      select(WATER, "intense"),
    ]);
  });

  describe("picking a level", () => {
    it.each([
      [5, "quiet", "mild"],
      [6, "balanced", "standard"],
      [7, "max_plus", "intense"],
    ])("mode %s sets the cleaning type, then suction, then water", (mode, speed, level) => {
      const { agent, sent } = fixture({ clean: "vacuum" });
      const last = config.setCleanMode(mode, agent);
      expect([...sent, last]).toEqual([
        select(CLEAN, "vac_and_mop"),
        fanSpeed(speed),
        select(WATER, level),
      ]);
    });

    it("uses a mapped suction select instead of the fan speed", () => {
      const { agent, sent } = fixture({ clean: "vacuum", suctionOptions: fan });
      const last = config.setCleanMode(6, agent);
      expect([...sent, last]).toEqual([
        select(CLEAN, "vac_and_mop"),
        select(SUCTION, "balanced"),
        select(WATER, "standard"),
      ]);
    });

    it("skips a water select that is unavailable", () => {
      const { agent, sent, states } = fixture({ clean: "vacuum" });
      states[WATER] = { state: "unavailable", attributes: {} };
      const last = config.setCleanMode(6, agent);
      expect([...sent, last]).toEqual([
        select(CLEAN, "vac_and_mop"),
        fanSpeed("balanced"),
      ]);
    });

    it.each([
      ["the water select offers no level", WATER, ["off"]],
      ["the cleaning type has no option", CLEAN, ["vacuum"]],
    ])("sends nothing when %s", (_name, id, options) => {
      const { agent, sent, states } = fixture({ clean: "vacuum" });
      states[id] = { state: options[0], attributes: { options } };
      expect(config.setCleanMode(5, agent)).toBe(false);
      expect(sent).toEqual([]);
    });

    it("sends nothing without a cleaning type select", () => {
      const { agent, sent, states } = fixture({ clean: "vacuum" });
      states[CLEAN] = undefined;
      expect(config.setCleanMode(5, agent)).toBe(false);
      expect(sent).toEqual([]);
    });

    it("refuses an id in the range that is no level", () => {
      const { agent, sent } = fixture({ clean: "vacuum" });
      expect(config.setCleanMode(8, agent)).toBe(false);
      expect(sent).toEqual([]);
    });
  });

  describe("reporting a level", () => {
    it.each([
      ["quiet", "mild", 5],
      ["balanced", "standard", 6],
      ["max_plus", "intense", 7],
      ["max_plus", "extreme", 7],
      ["balanced", "extreme", 1],
      ["turbo", "intense", 1],
      ["balanced", "off", 1],
    ])("suction %s with water %s is mode %s", (speed, level, mode) => {
      const { agent, entity } = fixture({ speed, water: level });
      expect(config.getCurrentMode(entity, agent)).toBe(mode);
    });

    it.each([
      ["quiet", "mild", 5],
      ["balanced", "standard", 6],
      ["turbo", "intense", 7],
      ["off", "mild", 1],
    ])("suction select at %s with water %s is mode %s", (speed, level, mode) => {
      const { agent, entity } = fixture({
        speed,
        water: level,
        suctionOptions: ["off", "quiet", "balanced", "turbo"],
      });
      const generic = createCleanModeConfig(
        ["quiet", "standard", "strong"],
        water,
        cleanOptions,
      );
      expect(generic.getCurrentMode(entity, agent)).toBe(mode);
    });

    it.each([
      ["mild", 50],
      ["standard", 51],
      ["intense", 52],
      ["off", 2],
    ])("water %s under Mop is mode %s", (level, mode) => {
      const { agent, entity } = fixture({ clean: "mop", water: level });
      expect(config.getCurrentMode(entity, agent)).toBe(mode);
    });
  });

  it("sets and reports suction only without a water select", () => {
    const dry = createCleanModeConfig(fan, undefined, cleanOptions);
    const picked = fixture({ clean: "vacuum", hasWaterSelect: false });
    const last = dry.setCleanMode(6, picked.agent);
    expect([...picked.sent, last]).toEqual([
      select(CLEAN, "vac_and_mop"),
      fanSpeed("balanced"),
    ]);
    const { agent, entity } = fixture({
      speed: "balanced",
      hasWaterSelect: false,
    });
    expect(dry.getCurrentMode(entity, agent)).toBe(6);
  });

  it("sets and reports water only when no fan speed has the level", () => {
    const sparse = createCleanModeConfig(
      ["balanced", "turbo"],
      water,
      cleanOptions,
    );
    const picked = fixture({ clean: "vacuum" });
    const last = sparse.setCleanMode(5, picked.agent);
    expect([...picked.sent, last]).toEqual([
      select(CLEAN, "vac_and_mop"),
      select(WATER, "mild"),
    ]);
    const { agent, entity } = fixture({ speed: "turbo", water: "mild" });
    expect(sparse.getCurrentMode(entity, agent)).toBe(5);
  });
});
