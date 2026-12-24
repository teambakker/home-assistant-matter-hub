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
const waterOptions = [
  "off",
  "slight",
  "mild",
  "standard",
  "intense",
  "extreme",
  "custom_water_flow",
];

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

  it("leaves a combined-only vacuum as it is", () => {
    const only = ["vacuum", "vac_and_mop"];
    expect(levelIds(fan, water, only)).toEqual([]);
    expect(levelIds(fan, undefined, only)).toEqual([]);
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

  it("follows custom fan speed tags with a mapped suction select", () => {
    const { Auto } = RvcCleanMode.ModeTag;
    // Both names say something else by themselves
    for (const name of ["max", "custom"]) {
      const speeds = ["quiet", name, "balanced"];
      const custom = createCleanModeConfig(speeds, water, cleanOptions, {
        [name]: Auto,
      });
      const picked = fixture({ clean: "vacuum", suctionOptions: speeds });
      const last = custom.setCleanMode(6, picked.agent);
      expect([...picked.sent, last]).toEqual([
        select(CLEAN, "vac_and_mop"),
        select(SUCTION, name),
        select(WATER, "standard"),
      ]);
      const shown = fixture({
        speed: name,
        water: "standard",
        suctionOptions: speeds,
      });
      expect(custom.getCurrentMode(shown.entity, shown.agent)).toBe(6);
    }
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

    it("sets selects that have no value yet", () => {
      const { agent, sent } = fixture({
        clean: "unknown",
        speed: "unknown",
        water: "unknown",
        suctionOptions: fan,
      });
      const last = config.setCleanMode(6, agent);
      expect([...sent, last]).toEqual([
        select(CLEAN, "vac_and_mop"),
        select(SUCTION, "balanced"),
        select(WATER, "standard"),
      ]);
    });

    it.each([
      [5, ["off", "slight", "medium", "high", "custom_water_flow"], "slight"],
      [5, ["off", "1", "2", "3", "custom_water_flow"], "1"],
      [7, ["off", "1", "2", "3", "custom_water_flow"], "3"],
      [6, ["custom", "1", "2", "3"], "2"],
    ])("does not take a custom option for mode %s in %s", (mode, options, option) => {
      const { agent, states } = fixture({ clean: "vacuum" });
      states[WATER] = { state: "off", attributes: { options } };
      expect(config.setCleanMode(mode, agent)).toEqual(select(WATER, option));
    });

    it("sends nothing when only a custom option is left for the level", () => {
      const { agent, sent, states } = fixture({ clean: "vacuum" });
      const options = ["off", "1", "2", "custom"];
      states[WATER] = { state: "off", attributes: { options } };
      expect(config.setCleanMode(7, agent)).toBe(false);
      expect(sent).toEqual([]);
    });

    it.each([
      ["missing", undefined],
      ["unavailable", { state: "unavailable", attributes: {} }],
      [
        "unavailable but still lists its options",
        { state: "unavailable", attributes: { options: waterOptions } },
      ],
    ])("skips a water select that is %s", (_name, state) => {
      const { agent, sent, states } = fixture({ clean: "vacuum" });
      states[WATER] = state;
      // Nothing returned: the level cannot be confirmed, so it is not held.
      expect(config.setCleanMode(6, agent)).toBeUndefined();
      expect(sent).toEqual([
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

    it.each([
      ["missing", undefined],
      [
        "unavailable",
        { state: "unavailable", attributes: { options: cleanOptions } },
      ],
    ])("sends nothing while the cleaning type select is %s", (_name, state) => {
      const { agent, sent, states } = fixture({ clean: "vacuum" });
      states[CLEAN] = state;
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
      ["max_plus", "extreme", 1],
      ["balanced", "slight", 1],
      ["quiet", "custom_water_flow", 1],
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

    it("reports no level while the water select is unavailable", () => {
      const { agent, entity, states } = fixture({ speed: "quiet" });
      states[WATER] = {
        state: "unavailable",
        attributes: { options: waterOptions },
      };
      expect(config.getCurrentMode(entity, agent)).toBe(1);
    });

    // Whatever a level sends has to read back as that level.
    it.each([
      ["Roborock", fan, waterOptions, undefined],
      ["Dreame", fan, ["slightly_dry", "moist", "wet"], undefined],
      ["off first, unknown names", fan, ["off", "1", "2", "3"], undefined],
      [
        "a suction select with other names",
        ["quiet", "standard", "strong"],
        waterOptions,
        ["off", "quiet", "balanced", "turbo"],
      ],
    ])("reads every pick back: %s", (_name, speeds, waters, suctionOptions) => {
      const robot = createCleanModeConfig(speeds, water, cleanOptions);
      for (const mode of [5, 6, 7]) {
        const { agent, entity, sent, states } = fixture({
          clean: "vacuum",
          suctionOptions,
        });
        states[WATER] = { state: waters[0], attributes: { options: waters } };
        const last = robot.setCleanMode(mode, agent);
        for (const action of [...sent, last] as ReturnType<typeof select>[]) {
          if (action.target === "vacuum.robot") {
            Object.assign(entity.attributes, action.data);
          } else {
            Object.assign(states[action.target] as object, {
              state: action.data.option,
            });
          }
        }
        expect(robot.getCurrentMode(entity, agent)).toBe(mode);
      }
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
