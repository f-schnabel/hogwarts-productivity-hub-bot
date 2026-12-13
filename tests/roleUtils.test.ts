import type { GuildMember } from "discord.js";
import { describe, expect, it } from "vitest";
import { Role } from "@/common/constants.ts";
import { hasAnyRole } from "@/discord/utils/role.ts";

function mockMember(roleIds: string[]): GuildMember {
  return {
    id: "member-id",
    roles: {
      cache: new Map(roleIds.map((roleId) => [roleId, {}])),
    },
  } as unknown as GuildMember;
}

describe("hasAnyRole", () => {
  it("counts a member as prefect when they have any configured prefect role", () => {
    expect(hasAnyRole(mockMember(["prefect-b"]), Role.PREFECT)).toBe(true);
  });

  it("ignores blank entries and whitespace in prefect role ids", () => {
    process.env.PREFECT_ROLE_IDS = " prefect-a, ,prefect-b ";

    expect(hasAnyRole(mockMember(["prefect-a"]), Role.PREFECT)).toBe(true);
  });

  it("does not count a member as prefect when none of their roles are configured", () => {
    expect(hasAnyRole(mockMember(["other-role"]), Role.PREFECT)).toBe(false);
  });

  it.each(["professor-a", "professor-b"])("grants professor permissions to %s", (roleId) => {
    expect(hasAnyRole(mockMember([roleId]), Role.PROFESSOR)).toBe(true);
  });

  it("does not grant professor permissions to an unrelated role", () => {
    expect(hasAnyRole(mockMember(["prefect-a", "other-role"]), Role.PROFESSOR)).toBe(false);
  });
});
