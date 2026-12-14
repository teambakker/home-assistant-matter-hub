import type { HomeAssistantEntityState } from "@home-assistant-matter-hub/common";
import type { Agent } from "@matter/main";
import { RvcCleanMode } from "@matter/main/clusters";
import { describe, expect, it } from "vitest";
import {
  buildSupportedModes,
  createCleanModeConfig,
} from "./vacuum-rvc-clean-mode-server.js";

const fan = [
  "quiet",
  "balanced",
  "turbo",
  "max",
  "max_plus",
  "off",
  "smart_mode",
  "custom",
];
const water = ["low", "medium", "high"];
const options = ["vacuum", "vac_and_mop", "mop", "custom", "smart_mode"];
const waterOptions = [
  "off",
  "mild",
  "standard",
  "intense",
  "extreme",
  "smart_mode",
  "custom",
];

function fixture(
  speed: string,
  level: string,
  cleanState = "vac_and_mop",
  suctionEntity?: string,
  withWater = true,
) {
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
    "select.clean_mode": { state: cleanState, attributes: { options } },
    "select.water": { state: level, attributes: { options: waterOptions } },
    "select.suction": { state: speed, attributes: { options: fan } },
  };
  const agent = {
    get: () => ({
      entityId: "vacuum.robot",
      state: {
        mapping: {
          cleaningModeEntity: "select.clean_mode",
          mopIntensityEntity: withWater ? "select.water" : undefined,
          suctionLevelEntity: suctionEntity,
        },
      },
      callAction: (a: unknown) => sent.push(a),
    }),
    env: { get: () => ({ getState: (id: string) => states[id] }) },
  } as unknown as Agent;
  return { agent, entity, sent, states };
}

describe("Vacuum & Mop levels", () => {
  const config = () => createCleanModeConfig(fan, water, options);

  it("advertises three levels in their own range", () => {
    const modes = buildSupportedModes(fan, water, options).filter(
      (m) => m.mode >= 5 && m.mode < 10,
    );
    const { Vacuum, Mop, Quiet, Auto, Max } = RvcCleanMode.ModeTag;
    expect(
      modes.map((m) => [m.mode, m.label, m.modeTags.map((t) => t.value)]),
    ).toEqual([
      [5, "Vacuum & Mop Quiet", [Vacuum, Mop, Quiet]],
      [6, "Vacuum & Mop Auto", [Vacuum, Mop, Auto]],
      [7, "Vacuum & Mop Max", [Vacuum, Mop, Max]],
    ]);
  });

  it.each([
    [5, "quiet", "mild"],
    [6, "balanced", "standard"],
    [7, "max_plus", "intense"],
  ])("mode %s sets clean type, suction and water", (mode, speed, level) => {
    const { agent, sent } = fixture("off", "off", "vacuum");
    const last = config().setCleanMode(mode, agent);
    expect([...sent, last]).toEqual([
      {
        action: "select.select_option",
        data: { option: "vac_and_mop" },
        target: "select.clean_mode",
      },
      {
        action: "vacuum.set_fan_speed",
        data: { fan_speed: speed },
        target: "vacuum.robot",
      },
      {
        action: "select.select_option",
        data: { option: level },
        target: "select.water",
      },
    ]);
  });

  it.each([
    ["quiet", "mild", 5],
    ["balanced", "standard", 6],
    ["max_plus", "intense", 7],
    ["max_plus", "extreme", 7],
    ["balanced", "extreme", 1],
    ["turbo", "intense", 1],
    ["balanced", "off", 1],
    ["quiet", "off", 1],
  ])("reports suction %s with water %s as mode %s", (speed, level, mode) => {
    const { agent, entity } = fixture(speed, level);
    expect(config().getCurrentMode(entity, agent)).toBe(mode);
  });

  it.each([
    ["mild", 50],
    ["standard", 51],
    ["intense", 52],
  ])("reports Mop water %s as mode %s", (level, mode) => {
    const { agent, entity } = fixture("off", level, "mop");
    expect(config().getCurrentMode(entity, agent)).toBe(mode);
  });

  it("does not report water off as a Mop level", () => {
    const { agent, entity } = fixture("off", "off", "mop");
    expect(config().getCurrentMode(entity, agent)).toBe(2);
  });

  it.each([
    [
      "a water select offering only off",
      { state: "off", attributes: { options: ["off"] } },
      "select.water",
    ],
    ["no cleaning type select", undefined, "select.clean_mode"],
  ])("sends nothing with %s", (_name, replacement, id) => {
    const { agent, sent, states } = fixture("off", "off", "vacuum");
    states[id] = replacement;
    expect(config().setCleanMode(5, agent)).toBe(false);
    expect(sent).toEqual([]);
  });

  it("offers suction levels without a water entity", () => {
    const modes = buildSupportedModes(fan, undefined, options);
    expect(modes.filter((m) => m.mode >= 5 && m.mode < 10)).toHaveLength(3);
  });

  it("adds none to a vacuum only robot", () => {
    const modes = buildSupportedModes(fan, water, ["vacuum"]);
    expect(
      modes.filter((m) => (m.mode >= 5 && m.mode < 10) || m.mode >= 50),
    ).toEqual([]);
  });

  it("sets a mapped suction select instead of the vacuum fan speed", () => {
    const { agent, sent } = fixture("off", "off", "vacuum", "select.suction");
    const last = config().setCleanMode(6, agent);
    expect([...sent, last]).toEqual([
      {
        action: "select.select_option",
        data: { option: "vac_and_mop" },
        target: "select.clean_mode",
      },
      {
        action: "select.select_option",
        data: { option: "balanced" },
        target: "select.suction",
      },
      {
        action: "select.select_option",
        data: { option: "standard" },
        target: "select.water",
      },
    ]);
  });

  it("reads a mapped suction select for the level", () => {
    const { agent, entity, states } = fixture(
      "off",
      "standard",
      "vac_and_mop",
      "select.suction",
    );
    states["select.suction"] = {
      state: "balanced",
      attributes: { options: fan },
    };
    expect(config().getCurrentMode(entity, agent)).toBe(6);
  });

  describe("suction select read back", () => {
    const quietList = ["quiet", "standard", "strong"];
    const reorderedOptions = ["off", "quiet", "balanced", "turbo", "max"];
    const cfg = () => createCleanModeConfig(quietList, water, options);

    it.each([
      ["quiet", "mild", 5],
      ["balanced", "standard", 6],
      ["turbo", "intense", 7],
    ])("reads suction option %s by level when the list names differ", (speed, level, mode) => {
      const { agent, entity, states } = fixture(
        "off",
        level,
        "vac_and_mop",
        "select.suction",
      );
      states["select.suction"] = {
        state: speed,
        attributes: { options: reorderedOptions },
      };
      expect(cfg().getCurrentMode(entity, agent)).toBe(mode);
    });

    it("does not read a suction select at off as Quiet", () => {
      const { agent, entity, states } = fixture(
        "off",
        "mild",
        "vac_and_mop",
        "select.suction",
      );
      states["select.suction"] = {
        state: "off",
        attributes: { options: ["off", "quiet", "balanced", "max"] },
      };
      const list = ["quiet", "balanced", "max"];
      expect(
        createCleanModeConfig(list, water, options).getCurrentMode(
          entity,
          agent,
        ),
      ).toBe(1);
    });
  });

  describe("water select unavailable", () => {
    it("sends the clean type and suction, skips water, refuses nothing", () => {
      const { agent, sent, states } = fixture("off", "off", "vacuum");
      states["select.water"] = {
        state: "unavailable",
        attributes: { options: waterOptions },
      };
      const last = config().setCleanMode(6, agent);
      expect([...sent, last]).toEqual([
        {
          action: "select.select_option",
          data: { option: "vac_and_mop" },
          target: "select.clean_mode",
        },
        {
          action: "vacuum.set_fan_speed",
          data: { fan_speed: "balanced" },
          target: "vacuum.robot",
        },
      ]);
    });
  });

  describe("no water select", () => {
    it("sets suction only and reads the level from suction", () => {
      const { agent, sent, entity } = fixture(
        "balanced",
        "off",
        "vacuum",
        undefined,
        false,
      );
      const cfg = createCleanModeConfig(fan, undefined, options);
      const last = cfg.setCleanMode(6, agent);
      expect([...sent, last]).toEqual([
        {
          action: "select.select_option",
          data: { option: "vac_and_mop" },
          target: "select.clean_mode",
        },
        {
          action: "vacuum.set_fan_speed",
          data: { fan_speed: "balanced" },
          target: "vacuum.robot",
        },
      ]);
      const read = fixture("balanced", "off", "vac_and_mop", undefined, false);
      expect(cfg.getCurrentMode(read.entity, read.agent)).toBe(6);
      expect(entity.attributes.fan_speed).toBe("balanced");
    });

    it("works the same for a combined only robot", () => {
      const only = ["vacuum", "vac_and_mop"];
      const cfg = createCleanModeConfig(fan, undefined, only);
      const { agent, sent } = fixture("off", "off", "vacuum", undefined, false);
      const last = cfg.setCleanMode(6, agent);
      expect(
        [...sent, last].map((a) => (a as { target: string }).target),
      ).toEqual(["select.clean_mode", "vacuum.robot"]);
    });
  });

  describe("fan list missing a level", () => {
    const sparse = ["balanced", "turbo"];
    const cfg = () => createCleanModeConfig(sparse, water, options);

    it("a level with no fan speed name sets water only", () => {
      const { agent, sent } = fixture("off", "off", "vacuum");
      const last = cfg().setCleanMode(5, agent);
      expect([...sent, last]).toEqual([
        {
          action: "select.select_option",
          data: { option: "vac_and_mop" },
          target: "select.clean_mode",
        },
        {
          action: "select.select_option",
          data: { option: "mild" },
          target: "select.water",
        },
      ]);
    });

    it("reports that level from water alone", () => {
      const { agent, entity } = fixture("turbo", "mild");
      expect(cfg().getCurrentMode(entity, agent)).toBe(5);
    });
  });

  describe("combined only robot", () => {
    const only = ["vacuum", "vac_and_mop"];
    const onlyConfig = () => createCleanModeConfig(fan, water, only);

    it("keeps its water ids and adds no level ids", () => {
      const modes = buildSupportedModes(fan, water, only);
      expect(modes.filter((m) => m.mode >= 5 && m.mode < 10)).toEqual([]);
      expect(modes.filter((m) => m.mode >= 50).map((m) => m.mode)).toEqual([
        50, 51, 52,
      ]);
    });

    it("sets suction with the water of the same level", () => {
      const { agent, sent } = fixture("off", "off", "vacuum");
      const last = onlyConfig().setCleanMode(51, agent);
      expect([...sent, last]).toEqual([
        {
          action: "select.select_option",
          data: { option: "vac_and_mop" },
          target: "select.clean_mode",
        },
        {
          action: "vacuum.set_fan_speed",
          data: { fan_speed: "balanced" },
          target: "vacuum.robot",
        },
        {
          action: "select.select_option",
          data: { option: "standard" },
          target: "select.water",
        },
      ]);
    });

    it("reports the water level as the mode", () => {
      const { agent, entity } = fixture("quiet", "standard");
      expect(onlyConfig().getCurrentMode(entity, agent)).toBe(51);
    });
  });
});
