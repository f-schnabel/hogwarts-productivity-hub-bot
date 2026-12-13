/**
 * Jest Test Setup
 * Global test configuration and mocks
 */
import { afterEach, vi } from "vitest";
import dayjs from "dayjs";
import advancedFormat from "dayjs/plugin/advancedFormat.js";
import customParseFormat from "dayjs/plugin/customParseFormat.js";
import relativeTime from "dayjs/plugin/relativeTime.js";
import timezone from "dayjs/plugin/timezone.js";
import utc from "dayjs/plugin/utc.js";

dayjs.extend(advancedFormat);
dayjs.extend(utc);
dayjs.extend(timezone);
dayjs.extend(relativeTime);
dayjs.extend(customParseFormat);
dayjs.tz.setDefault("UTC");

// Mock environment variables for testing
process.env.NODE_ENV = "test";
process.env.DB_NAME = "discord_bot_test";
process.env.DISCORD_TOKEN = "test-token";
process.env.PREFECT_ROLE_IDS = "prefect-a,prefect-b";
process.env.PROFESSOR_ROLE_IDS = "professor-a, , professor-b";
process.env.SUBMISSION_CHANNEL_IDS = "";
process.env.JOURNAL_CHANNEL_ID = "journal-channel-id";
process.env.ALERT_CHANNEL_ID = "alert-channel-id";
process.env.YEAR_ROLE_IDS = "";
process.env.OPENROUTER_API_KEY = "test-openrouter-api-key";

// Mock console methods in tests to reduce noise
globalThis.console = {
  ...console,
  log: vi.fn(),
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
};

// Mock Discord.js for testing
vi.mock("discord.js", () => ({
  Client: class MockClient {
    commands = new Map();
    login = vi.fn();
    on = vi.fn();
    user = { id: "test-bot-id" };
    users = {
      fetch: vi.fn().mockResolvedValue({
        send: vi.fn(),
      }),
    };
    channels = {
      fetch: vi.fn(),
    };
    guilds = {
      cache: new Map(),
    };
  },
  IntentsBitField: {
    Flags: {
      Guilds: 1,
      GuildMessages: 2,
      GuildMessageReactions: 4,
      MessageContent: 8,
      GuildMembers: 16,
      GuildVoiceStates: 32,
      DirectMessages: 64,
    },
  },
  SlashCommandBuilder: class MockSlashCommandBuilder {
    setName() {
      return this;
    }
    setDescription() {
      return this;
    }
    addStringOption(fn: (opt: unknown) => unknown) {
      fn(new MockSlashCommandOption());
      return this;
    }
    addIntegerOption(fn: (opt: unknown) => unknown) {
      fn(new MockSlashCommandOption());
      return this;
    }
    addBooleanOption(fn: (opt: unknown) => unknown) {
      fn(new MockSlashCommandOption());
      return this;
    }
    addUserOption(fn: (opt: unknown) => unknown) {
      fn(new MockSlashCommandOption());
      return this;
    }
    addAttachmentOption(fn: (opt: unknown) => unknown) {
      fn(new MockSlashCommandOption());
      return this;
    }
    addSubcommand(fn: (opt: unknown) => unknown) {
      fn(new MockSlashCommandBuilder());
      return this;
    }
    toJSON() {
      return {};
    }
  },
  EmbedBuilder: class MockEmbedBuilder {
    setTitle() {
      return this;
    }
    setDescription() {
      return this;
    }
    setColor() {
      return this;
    }
    addFields() {
      return this;
    }
    setFooter() {
      return this;
    }
    setTimestamp() {
      return this;
    }
  },
  AttachmentBuilder: class MockAttachmentBuilder {
    constructor(
      public readonly buffer?: Buffer,
      public readonly options?: { name?: string },
    ) {}
  },
  Collection: Map,
}));

class MockSlashCommandOption {
  setName() {
    return this;
  }
  setDescription() {
    return this;
  }
  setRequired() {
    return this;
  }
  addChoices() {
    return this;
  }
  setMinValue() {
    return this;
  }
  setMaxValue() {
    return this;
  }
  setAutocomplete() {
    return this;
  }
}

// Cleanup after each test
afterEach(() => {
  vi.clearAllMocks();
});
