# AGENTS.md

This file provides guidance to coding agents working with this repository.

**Maintenance**: If you discover outdated or incorrect information in this file while working in the codebase, automatically update it to reflect current reality.

## Development Commands

```bash
# Start the bot
pnpm start

# Analytics dev server (quick prototyping)
pnpm analytics:dev

# Register Discord slash commands (run after adding/modifying commands)
pnpm run register

# Testing
pnpm test run          # Run tests once
pnpm test:watch        # Run tests in watch mode
pnpm test:coverage     # Run tests with coverage

# Linting & Type Checking
pnpm lint              # Check linting issues
pnpm lint:fix          # Auto-fix linting issues
pnpm typecheck         # Run TypeScript type checking
pnpm validate          # Run both lint and typecheck

# Database Migrations
npx drizzle-kit migrate    # Apply migrations to database
npx drizzle-kit generate   # Generate new migration from schema changes
```

## Architecture Overview

### Core Structure

**Discord Bot**: Built with discord.js v14, uses slash commands and event-driven architecture.

**Database**: PostgreSQL via Drizzle ORM. Schema in `src/db/schema.ts`, connection/queries in `src/db/db.ts`. Drizzle config uses snake_case for DB columns.

**Entry Point**: `src/index.ts` initializes bot, registers events, starts scheduler, handles graceful shutdown.

**Events**: Located in `src/discord/events/`:

- `clientReady/` - Bot startup and voice-state reconciliation
- `interactionCreate/` - Slash commands, autocomplete, and button interactions
- `messageCreate/` - Message tracking for streaks
- `voiceStateUpdate/` - Voice channel join, leave, switch, session persistence, and year roles
- `guildMemberAdd/`, `guildMemberRemove/` - Member lifecycle handling. Rejoin reconciliation waits for Rules Screening to complete when needed.

**Commands**: Located under `src/discord/events/interactionCreate/` and registered by its `index.ts`:

- `admin/` - Admin commands and journal management
- `scoreboard/` - House/user scoreboards
- `submit/` - Point submissions and reminders
- `timezone.ts` - User timezone settings
- `user.ts` - User profile/stats
- `explain.ts` - AI explanations for member questions using OpenRouter

Each command exports:

- `data` - Discord command definition
- `execute()` - Main command handler
- `autocomplete()` - (optional) Autocomplete handler
- `buttonHandler()` - (optional) Button interaction handler

**Services** (in `src/services/`):

- `centralResetService.ts` - Timezone-based daily resets and submission reminders

**Discord Utils** (in `src/discord/utils/`):

- `alerting.ts` - Operational alerts to a configured Discord channel
- `interaction.ts` - Shared interaction formatting and replies
- `updateMember.ts` - Nickname and role updates

**Common** (in `src/common/` and `src/common/logging/`):

- `logging/logger.ts` - Structured logging
- `logging/console.ts` - Syslog-style console output
- `logging/monitoring.ts` - Prometheus metrics
- `constants.ts` - Shared constants

### Database Schema

**Tables** (defined in `src/db/schema.ts`):

- `userTable` - Discord users with house, timezone, points (daily/monthly/total), voice time, message streaks, announcedYear
- `voiceSessionTable` - Tracks voice channel sessions with duration calculation
- `submissionTable` - Pending/approved/rejected submissions for points
- `houseScoreboardTable` - Stores message IDs for persistent scoreboards
- `settingsTable` - Global settings (VC emoji, month start date)
- `pointAdjustmentTable` - Tracks manual point adjustments by admins

### Key Systems

**Points System**:

- First hour in VC: 5 points
- Subsequent hours: 2 points each
- Max 12 hours tracked per day
- Points also awarded via submissions

**Year Roles** (`src/discord/events/voiceStateUpdate/yearRole.ts`):

- Users progress Year 1-7 based on monthly voice time
- Thresholds: 1, 10, 20, 40, 80, 100, 120 hours
- Announcements sent to configured channel on promotion
- Checked when a user leaves VC and when they switch channels (switch counts the open session's time so far)

**Monthly Reset** (`/admin reset-monthly-points`):

- Splits open voice sessions at the reset (old part closes 1ms before it and is awarded to the old month)
- Resets monthly points/voice time but keeps daily ones; until the user's next daily reset, daily minus monthly voice time is the time before the reset (`getPreResetVoiceTime` in `src/discord/core/points.ts`)
- On the reset day, new-month points only count hours after the reset, and the first hour after it gives 5 points only if the first-hour bonus wasn't already earned before the reset that day (2 points otherwise); the 12h daily cap covers both parts
- The reset time is stored as `sessionsSplitAt` on the house cup month row (`getSplitResetTimes` in `src/db/db.ts`); resets from before the split have none and count the reset day as one day
- `/admin check-integrity`/`fix-integrity` and `fix-voice-session` apply the same rule at every stored reset time; `fix-voice-session` rejects end times past a reset that split the session

**Timezone-Based Daily Resets** (`src/services/centralResetService.ts`):

- Runs every 15 minutes to check users needing reset, including timezones with half-hour and quarter-hour offsets
- Per-user timezone handling (users reset at their local midnight)
- Splits voice sessions at the user's exact local-midnight boundary before reset and reopens them at the same boundary
- Resets dailyPoints, dailyVoiceTime, dailyMessages
- Handles message streaks (resets to 0 if user didn't meet min messages)
- Server boosters get automatic daily streak credit

**Voice Session Tracking** (`src/discord/events/voiceStateUpdate/voiceSession.ts`):

- Sessions tracked in DB with join/leave timestamps
- Tracked channel switches update the open session's channel metadata without closing it
- Reconnects under 30 seconds resume the previous session when no reset boundary was crossed
- Points and voice time are awarded when a session ends
- Sessions auto-closed during daily reset

**Message Streaks**:

- Users must send MIN_DAILY_MESSAGES_FOR_STREAK (3) messages/day
- Streak shown in nickname with fire emoji
- Streak increments once per day on threshold hit
- Boosters automatically maintain streak
- `/admin freeze <user>` toggles a streak freeze: a frozen user's streak resets to 0 at their next daily reset even if they met the threshold (boosters can't be frozen)

**Analytics Dashboard** (`src/web/analytics.ts`):

- Web dashboard with Twig templates (in `views/`)
- Routes: house scoreboard, leaderboard, user profiles
- Templates: houses.twig, leaderboard.twig, user.twig

**Monitoring** (`src/common/logging/monitoring.ts`):

- Prometheus metrics exposed on http://localhost:8080/metrics
- Tracks interaction execution time, voice session duration, reset duration
- Express server for metrics endpoint

**Logging** (`src/common/logging/logger.ts`):

- Structured logging with operation IDs for tracing
- Format: `[Scope] [opId] key=value message`
- OpId prefixes: cmd, vc, rst, msg, vcscan, start, shtdwn
- Logs sent to stdout with syslog priority levels (via `src/common/logging/console.ts`)
- Use `createLogger(scope)` to create scoped loggers with debug/info/warn/error methods

**Error Handling**:

- `src/discord/utils/alerting.ts` - Send critical error and deployment alerts to the configured channel
- Uncaught exceptions/rejections sent to the alert channel
- `src/common/deployment.ts` - On startup, posts commit summaries since the last announced commit (stored in gitignored `.last-deployed-commit`)
- Graceful shutdown closes voice sessions before exit

### Environment Variables

Required in `.env` (see `.env.example`):

- `DISCORD_TOKEN` - Bot token
- `CLIENT_ID` - Application ID
- `GUILD_ID` - Discord server ID
- `DB_NAME`, `DB_USER`, `DB_PASSWORD`, `DB_HOST` - PostgreSQL credentials
- `OWNER_ID` - Discord user ID used for owner permissions
- `ALERT_CHANNEL_ID` - Channel for operational error and deployment alerts
- `GRYFFINDOR_ROLE_ID`, `SLYTHERIN_ROLE_ID`, `HUFFLEPUFF_ROLE_ID`, `RAVENCLAW_ROLE_ID` - House roles
- `PREFECT_ROLE_IDS` - Comma-separated prefect role IDs
- `PROFESSOR_ROLE_IDS` - Comma-separated professor role IDs
- `VC_ROLE_ID` - Voice channel role
- `YEAR_ROLE_IDS` - Comma-separated Year 1-7 role IDs
- `YEAR_ANNOUNCEMENT_CHANNEL_ID` - Channel for year promotions
- `EXCLUDE_VOICE_CHANNEL_IDS` - Voice channels to exclude from tracking
- `SUBMISSION_CHANNEL_IDS` - Channels for submissions
- `MYSTERY_SECRET` - (optional) Secret to bypass mystery mode in analytics
- `OPENROUTER_API_KEY` - (optional) Enables `/explain` responses through OpenRouter; year promotion announcements currently always use static fallback messages

### Command Pattern

Commands follow this structure:

```typescript
export default {
  data: new SlashCommandBuilder().setName("command").setDescription("Description"),
  async execute(interaction) {
    // Command logic
  },
  async autocomplete(interaction) {
    /* optional */
  },
  async buttonHandler(interaction, event, data) {
    /* optional */
  },
};
```

### Testing

Uses Vitest. Test files should be in the `tests` directory.

### Code Style

- Prettier config in package.json: 120 char width, 2 space tabs, semicolons, double quotes
- ESLint with TypeScript rules
- snake_case for DB columns (via Drizzle config), camelCase for TypeScript
