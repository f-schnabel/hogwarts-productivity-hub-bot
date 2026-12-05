import {
  Attachment,
  AttachmentBuilder,
  bold,
  ButtonInteraction,
  channelMention,
  ChatInputCommandInteraction,
  ComponentType,
  GuildMember,
  MessageFlags,
  messageLink,
  ModalSubmitInteraction,
  SlashCommandBuilder,
  StringSelectMenuInteraction,
  TextInputStyle,
  time,
  userMention,
  type APIModalInteractionResponseCallbackData,
} from "discord.js";
import dayjs from "dayjs";
import { awardPoints } from "@/discord/core/points.ts";
import { hasAnyRole } from "@/discord/utils/role.ts";
import { errorReply, inGuild } from "@/discord/utils/interaction.ts";
import assert from "node:assert";
import { db, getHouseFromMember, getMonthStartDate, getUserTimezone } from "@/db/db.ts";
import { submissionTable } from "@/db/schema.ts";
import { and, eq, gte, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { DEFAULT_SUBMISSION_POINTS, Role, SUBMISSION_TYPES } from "@/common/constants.ts";
import type { Command, SubmissionType } from "@/common/types.ts";
import { sendAlert } from "../../../utils/alerting.ts";
import { getSubmissionTypeLabel, submissionMessage } from "./submissionMessage.ts";
import { getSubmissionDayBounds } from "./dayBounds.ts";
import {
  canSetSubmissionReminder,
  getReminderOptions,
  REMINDER_ACTIVE_STATUSES,
  validateReminderValue,
} from "./reminders.ts";
import { oneLine, stripIndent } from "common-tags";

const SUBMISSION_CHANNEL_IDS = process.env.SUBMISSION_CHANNEL_IDS.split(",");

/** Upload limit for bots in guilds without boosts, bigger screenshots keep using the Discord URL. */
const MAX_SCREENSHOT_REUPLOAD_BYTES = 10 * 1024 * 1024;

/**
 * Downloads the screenshot so it can be re-uploaded with the submission message.
 * The URL of a slash command attachment is temporary and Discord sometimes fails to load it into the embed,
 * a file attached to the message itself stays available.
 * Returns null if the screenshot is too big or the download fails, the caller then falls back to the URL.
 */
async function downloadScreenshot(
  screenshot: Attachment,
): Promise<{ name: string; file: AttachmentBuilder } | null> {
  if (screenshot.size > MAX_SCREENSHOT_REUPLOAD_BYTES) return null;

  try {
    const response = await fetch(screenshot.url, { signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);

    // Fixed name, Discord rewrites unusual file names which would break the attachment:// reference
    const extension = /\.[a-z0-9]+$/i.exec(screenshot.name)?.[0].toLowerCase() ?? ".png";
    const name = `screenshot${extension}`;
    return { name, file: new AttachmentBuilder(Buffer.from(await response.arrayBuffer()), { name }) };
  } catch (error) {
    await sendAlert(
      `Failed to download submission screenshot, falling back to its URL. error: ${error instanceof Error ? error.message : "Unknown Error"}`,
    );
    return null;
  }
}

export default {
  data: new SlashCommandBuilder()
    .setName("submit")
    .setDescription("Submit a new or completed to-do list")
    .addStringOption((option) =>
      option
        .setName("type")
        .setDescription("Choose whether this is your new or completed list")
        .setRequired(true)
        .addChoices(
          { name: "New List", value: SUBMISSION_TYPES.NEW },
          { name: "Completed List", value: SUBMISSION_TYPES.COMPLETED },
        ),
    )
    .addAttachmentOption((option) =>
      option.setName("screenshot").setDescription("A screenshot of your work").setRequired(true),
    ),

  /**
   * Submit a score for approval.
   * Defers before validation that touches the database so Discord receives an
   * acknowledgement before the interaction token can expire.
   */
  async execute(interaction: ChatInputCommandInteraction): Promise<void> {
    if (!inGuild(interaction)) return;

    if (!hasAnyRole(interaction.member, Role.OWNER) && !SUBMISSION_CHANNEL_IDS.includes(interaction.channelId)) {
      await errorReply(
        interaction,
        "Invalid Channel",
        `You can use this command in the following channel${SUBMISSION_CHANNEL_IDS.length > 1 ? "s" : ""}: ${SUBMISSION_CHANNEL_IDS.map((id) => channelMention(id)).join(", ")}.`,
      );

      return;
    }

    const screenshot     = interaction.options.getAttachment("screenshot", true);
    const submissionType = interaction.options.getString("type", true) as SubmissionType;

    // Only images can be shown in the submission embed
    if (screenshot.contentType && !screenshot.contentType.startsWith("image/")) {
      await errorReply(
        interaction,
        "Invalid Screenshot",
        "The screenshot has to be an image (for example PNG or JPG). Please submit again with an image file.",
      );
      return;
    }

    await interaction.deferReply();

    const house = getHouseFromMember(interaction.member);
    if (!house) {
      await errorReply(
        interaction,
        "Multiple Houses Assigned",
        "You have more than one house role assigned. Please contact a Head Person to fix your house roles before submitting.",
        { deferred: true },
      );
      return;
    }

    // Fetch user's timezone for validation and display
    const userTimezone = await getUserTimezone(interaction.member.id);
    const { dayStart, dayEnd } = getSubmissionDayBounds(userTimezone);
    const sameDaySubmissions = await db.query.submissionTable.findMany({
      where: and(
        eq(submissionTable.discordId, interaction.member.id),
        gte(submissionTable.submittedAt, dayStart.toDate()),
        lt(submissionTable.submittedAt, dayEnd.toDate()),
        inArray(submissionTable.status, ["PENDING", "APPROVED"]),
        isNotNull(submissionTable.submissionType),
      ),
    });

    const newSubmission = sameDaySubmissions.find((s) => s.submissionType === SUBMISSION_TYPES.NEW);
    const completedSubmission = sameDaySubmissions.find((s) => s.submissionType === SUBMISSION_TYPES.COMPLETED);

    const firstSubmission = sameDaySubmissions[0];
    if (submissionType === SUBMISSION_TYPES.NEW && firstSubmission?.submissionType) {
      const blockingSubmissionUrl =
        firstSubmission.channelId && firstSubmission.messageId
          ? messageLink(firstSubmission.channelId, firstSubmission.messageId, process.env.GUILD_ID)
          : null;

      await errorReply(
        interaction,
        "New List Already Submitted Today",
        oneLine`
          You already have a ${bold(getSubmissionTypeLabel(firstSubmission.submissionType))} with status ${bold(firstSubmission.status.toLowerCase())} today,
          so you cannot submit another one.
          ${blockingSubmissionUrl ? ` You can view the blocking submission [here](${blockingSubmissionUrl}).` : ""}
          If the blocking submission is still pending and incorrect, you can cancel it from the submission message.`,
        { deferred: true },
      );
      return;
    }

    if (submissionType === SUBMISSION_TYPES.COMPLETED && completedSubmission) {
      const blockingSubmissionUrl =
        completedSubmission.channelId && completedSubmission.messageId
          ? messageLink(completedSubmission.channelId, completedSubmission.messageId, process.env.GUILD_ID)
          : null;

      await errorReply(
        interaction,
        "Completed List Already Submitted Today",
        oneLine`
          You already have a ${bold("Completed List")} with status ${bold(completedSubmission.status.toLowerCase())} today, 
          so you cannot submit another one.
          ${blockingSubmissionUrl ? ` You can view the blocking submission [here](${blockingSubmissionUrl}).` : ""}
          If the blocking submission is still pending and incorrect, you can cancel it from the submission message.`,
        { deferred: true },
      );
      return;
    }

    if (submissionType === SUBMISSION_TYPES.COMPLETED && newSubmission) {
      const retryTime = dayjs(newSubmission.submittedAt).add(1, "hour");
      const tooLate = retryTime.isAfter(dayEnd) || retryTime.isSame(dayEnd);

      if (dayjs().isBefore(retryTime)) {
        const waitMessage = tooLate
          ? "It is too late to submit again today."
          : `Otherwise please wait until ${time(retryTime.toDate())} before submitting again.`;

        await errorReply(
          interaction,
          "Please wait before submitting again",
          stripIndent`
            ${bold("There has to be at least an hour between submitting the new and the completed To-Do List")}. You already have submitted in the past hour.

            If the previous submission was wrong you can cancel it by clicking on the button above.
            ${waitMessage}`,
          { deferred: true },
        );
        return;
      }
    }

    const linkedSubmission = submissionType === SUBMISSION_TYPES.COMPLETED ? newSubmission : undefined;
    const monthStartDate = await getMonthStartDate();
    const screenshotFile = await downloadScreenshot(screenshot);
    const [submission] = await db
      .insert(submissionTable)
      .values({
        discordId: interaction.member.id,
        points: DEFAULT_SUBMISSION_POINTS,
        // attachment:// points at the file re-uploaded with the reply, it stays valid on later edits of that message
        screenshotUrl: screenshotFile ? `attachment://${screenshotFile.name}` : screenshot.url,
        house: house,
        submissionType,
        linkedSubmissionId: linkedSubmission?.id ?? null,
        // Calculate next house submission ID by counting existing submissions
        houseId: sql`(
          SELECT COUNT(*) + 1
          FROM ${submissionTable}
          WHERE ${submissionTable.house} = ${house}
            AND ${submissionTable.submittedAt} >= ${monthStartDate}
        )`,
      })
      .returning();
    assert(submission, "Failed to create submission");

    // Send the reply and capture message ID for future cross-referencing
    const reply = await interaction.editReply({
      ...(await submissionMessage({ submission, userTimezone, linkedSubmission })),
      files: screenshotFile ? [screenshotFile.file] : [],
    });

    // Update the submission with the message ID and channel ID
    await db.update(submissionTable).set({ messageId: reply.id, channelId: reply.channelId }).where(eq(submissionTable.id, submission.id));

    // If linked to a previous submission, update that message with cross-reference
    if (linkedSubmission?.channelId && linkedSubmission.messageId) {
      try {
        const channel = await interaction.client.channels.fetch(linkedSubmission.channelId);
        if (channel?.isTextBased()) {
          const linkedMessage = await channel.messages.fetch(linkedSubmission.messageId);
          await linkedMessage.edit(
            await submissionMessage({
              submission: linkedSubmission,
              userTimezone,
              linkedSubmission: {
                channelId: reply.channelId,
                messageId: reply.id,
              },
            }),
          );
        }
      } catch (error) {
        // If we can't update the linked message, continue silently
        await sendAlert(
          `Failed to update linked submission message for submission ID ${linkedSubmission.id} error: ${error instanceof Error ? error.message : "Unknown Error"}`,
        );
      }
    }
    if (userTimezone === "UTC") {
      await interaction.followUp({
        content: `${userMention(interaction.user.id)}\nYour timezone is not set yet. Please adjust it in ${channelMention(process.env.GRINGOTTS_CHANNEL_ID)} using command \`/timezone\`.`,
      });
    }
  },

  async buttonHandler(interaction: ButtonInteraction, event: string, submissionId: string | undefined): Promise<void> {
    const member = interaction.member as GuildMember;
    assert(submissionId, "No data provided in button interaction");

    if (event === "cancel") {
      await cancelSubmission(Number.parseInt(submissionId), interaction);
      return;
    }

    if (event === "reminder") {
      await showReminderSelect(Number.parseInt(submissionId), interaction);
      return;
    }

    if (!hasAnyRole(member, Role.PREFECT)) {
      await interaction.reply({
        content: "You do not have permission to perform this action.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    let reason: string | undefined = undefined;
    let modalResponse: ModalSubmitInteraction | undefined = undefined;

    if (event === "reject") {
      const modal: APIModalInteractionResponseCallbackData = {
        title: "Reject Submission",
        custom_id: `rejectModal-${submissionId}`,
        components: [{
          type: ComponentType.Label,
          label: "Please provide a reason for rejection:",
          component: {
            type: ComponentType.TextInput,
            style: TextInputStyle.Short,
            custom_id: "reasonInput",
            required: true,
          },
        }],
      };
      await interaction.showModal(modal);

      try {
        modalResponse = await interaction.awaitModalSubmit({
          filter: (i) => i.customId === `rejectModal-${submissionId}` && i.user.id === interaction.user.id,
          time: 60000,
        });
        reason = modalResponse.fields.getTextInputValue("reasonInput");
        await modalResponse.deferUpdate();
      } catch {
        return;
      }
    } else {
      await interaction.deferUpdate();
    }

    const review = event === "approve"
      ? { status: "APPROVED" as const, reviewedAt: new Date(), reviewedBy: member.id }
      : { status: "REJECTED" as const, reviewedAt: new Date(), reviewedBy: member.id, reminderAt: null };
    const [submission] = await db
      .update(submissionTable)
      .set(review)
      .where(and(eq(submissionTable.id, Number.parseInt(submissionId)), eq(submissionTable.status, "PENDING")))
      .returning();

    if (!submission) {
      await interaction.followUp({
        content: "This submission has already been reviewed.",
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    // Find linked submission (either this links to another, or another links to this)
    const linkedSubmission = await db.query.submissionTable.findFirst({
      columns: { channelId: true, messageId: true },
      where: or(
        submission.linkedSubmissionId ? eq(submissionTable.id, submission.linkedSubmissionId) : undefined,
        eq(submissionTable.linkedSubmissionId, submission.id),
      ),
    });

    const messageUpdate = await submissionMessage({ submission, reason, linkedSubmission });
    if (modalResponse) {
      await modalResponse.editReply(messageUpdate);
    } else {
      await interaction.editReply(messageUpdate);
    }

    if (event === "approve") {
      await awardPoints(db, submission.discordId, submission.points);
    } else if (event === "reject") {
      assert(reason, "Rejection reason must be provided");
      const submissionLink = messageLink(interaction.channelId, interaction.message.id, process.env.GUILD_ID);
      await interaction.followUp(
        `${userMention(submission.discordId)} Your [submission](${submissionLink}) was rejected. Reason: ${reason}`,
      );
    }
  },

} as Command;

async function showReminderSelect(submissionId: number, interaction: ButtonInteraction) {
  const submission = await db.query.submissionTable.findFirst({
    where: and(
      eq(submissionTable.id, submissionId),
      inArray(submissionTable.status, REMINDER_ACTIVE_STATUSES),
      eq(submissionTable.submissionType, SUBMISSION_TYPES.NEW),
    ),
  });

  if (!submission) {
    await interaction.reply({
      content: "This reminder can only be set on a pending or approved New List submission.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (submission.discordId !== interaction.user.id) {
    await interaction.reply({
      content: "Only the submitter can set a reminder for this submission.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (!canSetSubmissionReminder(submission)) {
    await interaction.reply({
      content: "This submission already has a reminder set.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const userTimezone = await getUserTimezone(interaction.user.id);
  const options = getReminderOptions(userTimezone);

  if (options.length === 0) {
    await interaction.reply({
      content: `There are no remaining reminder times today in your timezone (${userTimezone}).`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const response = await interaction.reply({
    content: `Choose when you want to be reminded today (${userTimezone}).`,
    components: [{
      type: ComponentType.ActionRow,
      components: [{
        type: ComponentType.StringSelect,
        customId: `submit|reminder-time|${submission.id}`,
        placeholder: "Select reminder time",
        options,
      }],
    }],
    flags: MessageFlags.Ephemeral,
    withResponse: true,
  });
  const responseMessage = response.resource?.message;
  assert(responseMessage, "Reminder response message missing");

  try {
    const selectInteraction = await responseMessage.awaitMessageComponent({
      componentType: ComponentType.StringSelect,
      filter: (i) => i.customId === `submit|reminder-time|${submission.id}` && i.user.id === interaction.user.id,
      time: 60000,
    });

    await saveReminderSelection(submission.id, selectInteraction);
  } catch {
    await interaction.editReply({
      content: "Reminder selection timed out. Please use the Set reminder button again.",
      components: [],
    });
  }
}

async function saveReminderSelection(submissionId: number, interaction: StringSelectMenuInteraction) {
  const selectedValue = interaction.values[0];
  assert(selectedValue, "Reminder selection missing value");

  const userTimezone = await getUserTimezone(interaction.user.id);
  const reminderAt = validateReminderValue(selectedValue, userTimezone);

  if (!reminderAt) {
    await interaction.update({
      content: "That reminder time is no longer available. Please use the Set reminder button again.",
      components: [],
    });
    return;
  }

  const [submission] = await db
    .update(submissionTable)
    .set({ reminderAt })
    .where(
      and(
        eq(submissionTable.id, submissionId),
        eq(submissionTable.discordId, interaction.user.id),
        inArray(submissionTable.status, REMINDER_ACTIVE_STATUSES),
        eq(submissionTable.submissionType, SUBMISSION_TYPES.NEW),
        isNull(submissionTable.reminderAt),
      ),
    )
    .returning();

  if (!submission) {
    await interaction.update({
      content: "This reminder could not be set. It may already have a reminder or belong to another user.",
      components: [],
    });
    return;
  }

  await refreshSubmissionMessage(submission, userTimezone, interaction.client);

  await interaction.update({
    content: `Reminder set for ${dayjs(reminderAt).tz(userTimezone).format("h:mm A")} today.`,
    components: [],
  });
}

async function refreshSubmissionMessage(
  submission: typeof submissionTable.$inferSelect,
  userTimezone: string,
  client: StringSelectMenuInteraction["client"],
) {
  if (!submission.channelId || !submission.messageId) return;

  const linkedSubmission = await db.query.submissionTable.findFirst({
    columns: { channelId: true, messageId: true },
    where: or(
      submission.linkedSubmissionId ? eq(submissionTable.id, submission.linkedSubmissionId) : undefined,
      eq(submissionTable.linkedSubmissionId, submission.id),
    ),
  });

  try {
    const channel = await client.channels.fetch(submission.channelId);
    if (!channel?.isTextBased()) return;

    const message = await channel.messages.fetch(submission.messageId);
    await message.edit(await submissionMessage({ submission, userTimezone, linkedSubmission }));
  } catch (error) {
    await sendAlert(
      `Failed to refresh reminder button for submission ID ${submission.id} error: ${error instanceof Error ? error.message : "Unknown Error"}`,
    );
  }
}

async function cancelSubmission(submissionId: number, interaction: ButtonInteraction) {
  await interaction.deferUpdate();

  const [canceled] = await db
    .update(submissionTable)
    .set({ status: "CANCELED", reviewedAt: new Date(), reviewedBy: interaction.user.id, reminderAt: null })
    .where(
      and(
        eq(submissionTable.id, submissionId),
        eq(submissionTable.status, "PENDING"),
        eq(submissionTable.discordId, interaction.user.id),
      ),
    )
    .returning();

  if (!canceled) {
    await interaction.followUp({
      content: "This submission has already been reviewed or belongs to another user.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.editReply(await submissionMessage({ submission: canceled }));
  return;
}
