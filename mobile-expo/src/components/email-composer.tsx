import { useMemo, useState } from "react";
import { Alert, Pressable, StyleSheet, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { errorMessage } from "@/api/client";
import { integrationsApi, leadsApi } from "@/api/endpoints";
import { qk } from "@/api/keys";
import type { EmailDraft } from "@/api/types";
import { useToast } from "@/providers/toast";
import { AppText } from "@/components/ui/text";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Field } from "@/components/ui/field";
import { InlineNotice } from "@/components/notices";
import { colors, radius } from "@/theme";
import { words } from "@/lib/format";

type Tone = "warm" | "professional" | "concise" | "direct";
type Length = "keep" | "shorter" | "much-shorter";

const tones: { value: Tone; label: string }[] = [
  { value: "warm", label: "Warm" },
  { value: "professional", label: "Professional" },
  { value: "concise", label: "Concise" },
  { value: "direct", label: "Direct" }
];

const lengths: { value: Length; label: string }[] = [
  { value: "keep", label: "Same length" },
  { value: "shorter", label: "Shorter" },
  { value: "much-shorter", label: "Much shorter" }
];

export function EmailComposer({
  leadId,
  contactId,
  draft,
  recipientName,
  recipientEmail,
  companyName,
  onSent,
  onClose
}: {
  leadId: string;
  contactId: string;
  draft: EmailDraft;
  recipientName: string;
  recipientEmail: string;
  companyName: string;
  onSent?: () => void;
  onClose?: () => void;
}) {
  const { notify } = useToast();
  const queryClient = useQueryClient();
  const [subject, setSubject] = useState(draft.subject);
  const [body, setBody] = useState(draft.body);
  const [followUpSubject, setFollowUpSubject] = useState(draft.followUpSubject ?? "");
  const [followUpBody, setFollowUpBody] = useState(draft.followUpBody ?? "");
  const [previous, setPrevious] = useState<EmailDraft | null>(null);
  const [showPolish, setShowPolish] = useState(false);
  const [tone, setTone] = useState<Tone>("warm");
  const [length, setLength] = useState<Length>("keep");
  const [instructions, setInstructions] = useState("");
  const [sent, setSent] = useState(false);

  const accountQuery = useQuery({ queryKey: qk.emailAccount, queryFn: integrationsApi.email });
  const connected = accountQuery.data?.connected ?? false;

  const wordCount = useMemo(() => words(body), [body]);
  const subjectWords = useMemo(() => words(subject), [subject]);
  const canSend =
    connected &&
    subject.trim().length > 0 &&
    subjectWords <= 50 &&
    body.trim().length >= 40 &&
    !sent;

  const polish = useMutation({
    mutationFn: () =>
      leadsApi.polish(leadId, contactId, {
        subject,
        body,
        ...(followUpSubject.trim() ? { followUpSubject } : {}),
        ...(followUpBody.trim() ? { followUpBody } : {}),
        tone,
        length,
        ...(instructions.trim() ? { instructions: instructions.trim() } : {})
      }),
    onSuccess: (result) => {
      const hadInstructions = Boolean(instructions.trim());
      setPrevious({ subject, body, coverLetter: draft.coverLetter, followUpSubject, followUpBody });
      setSubject(result.draft.subject);
      setBody(result.draft.body);
      if (result.draft.followUpSubject) setFollowUpSubject(result.draft.followUpSubject);
      if (result.draft.followUpBody) setFollowUpBody(result.draft.followUpBody);
      setShowPolish(false);
      notify(hadInstructions ? "Changes applied to your draft." : "Polished without losing your voice.", "success");
    },
    onError: (error) => notify(errorMessage(error), "error")
  });

  const send = useMutation({
    mutationFn: () =>
      leadsApi.send(leadId, contactId, {
        subject: subject.trim(),
        body: body.trim(),
        ...(followUpSubject.trim() ? { followUpSubject: followUpSubject.trim() } : {}),
        ...(followUpBody.trim() ? { followUpBody: followUpBody.trim() } : {})
      }),
    onSuccess: () => {
      setSent(true);
      void queryClient.invalidateQueries({ queryKey: qk.sent });
      void queryClient.invalidateQueries({ queryKey: qk.lead(leadId) });
      void queryClient.invalidateQueries({ queryKey: qk.leads });
      notify(`Email sent to ${recipientName}. Follow-up scheduled in 7 days.`, "success");
      onSent?.();
    },
    onError: (error) => notify(errorMessage(error), "error")
  });

  function confirmSend() {
    Alert.alert(
      "Send this email?",
      `To ${recipientName} <${recipientEmail}>\n\nA shorter follow-up will be scheduled automatically and sent once.`,
      [
        { text: "Cancel", style: "cancel" },
        { text: "Send", onPress: () => send.mutate() }
      ]
    );
  }

  function undo() {
    if (!previous) return;
    setSubject(previous.subject);
    setBody(previous.body);
    setFollowUpSubject(previous.followUpSubject);
    setFollowUpBody(previous.followUpBody);
    setPrevious(null);
    notify("Restored the previous draft.");
  }

  if (sent) {
    return (
      <Card tone="sage" style={{ alignItems: "center", gap: 12, paddingVertical: 32 }}>
        <View style={styles.sentIcon}>
          <Ionicons name="checkmark" size={26} color={colors.sageInk} />
        </View>
        <View style={{ gap: 4, alignItems: "center" }}>
          <AppText variant="headline">Sent to {recipientName}</AppText>
          <AppText variant="caption" color={colors.textMuted} align="center" style={{ maxWidth: 280 }}>
            A single follow-up is scheduled for seven days from now. It will not attach your resume or repeat links.
          </AppText>
        </View>
        {onClose ? <Button variant="secondary" label="Done" onPress={onClose} /> : null}
      </Card>
    );
  }

  return (
    <View style={{ gap: 14 }}>
      <View style={styles.recipient}>
        <View style={{ flex: 1, gap: 1 }}>
          <AppText variant="caption" color={colors.textMuted}>
            To
          </AppText>
          <AppText variant="label" weight="600" numberOfLines={1}>
            {recipientName} · {companyName}
          </AppText>
          <AppText variant="caption" color={colors.textMuted} numberOfLines={1}>
            {recipientEmail}
          </AppText>
        </View>
        <Ionicons name="person-circle-outline" size={26} color={colors.sageDeep} />
      </View>

      {!connected && !accountQuery.isLoading ? (
        <InlineNotice
          tone="orange"
          icon="mail-unread-outline"
          title="Connect Gmail before sending"
          body="Open Settings and connect your Google account. You can still write and polish the draft now."
        />
      ) : null}

      <Field
        label="Subject"
        value={subject}
        onChangeText={setSubject}
        placeholder="Quick question about the platform role"
        multiline
        maxLength={200}
        helper={`${subjectWords}/50 words`}
        error={subjectWords > 50 ? "Keep the subject under 50 words." : null}
      />

      <View style={{ gap: 5 }}>
        <View style={styles.bodyHeader}>
          <AppText variant="caption" weight="600" color={colors.textMuted}>
            Email
          </AppText>
          <AppText variant="caption" color={colors.textFaint}>
            {wordCount} words
          </AppText>
        </View>
        <Field
          value={body}
          onChangeText={setBody}
          multiline
          minHeight={300}
          placeholder="Write like a person, not a brochure…"
          style={{ fontFamily: undefined, lineHeight: 22 }}
        />
        <AppText variant="caption" color={colors.textFaint}>
          Plain text only. Your signature is added once when it sends.
        </AppText>
      </View>

      <View style={styles.actionRow}>
        <Button
          size="sm"
          variant="secondary"
          label={showPolish ? "Close polish" : "Polish"}
          icon="sparkles-outline"
          onPress={() => setShowPolish((value) => !value)}
        />
        {previous ? (
          <Button size="sm" variant="ghost" label="Undo" icon="arrow-undo-outline" onPress={undo} />
        ) : null}
      </View>

      {showPolish ? (
        <Card tone="inset" style={{ gap: 12 }}>
          <View style={{ gap: 3 }}>
            <AppText variant="label" weight="600">
              Polish the draft
            </AppText>
            <AppText variant="caption" color={colors.textMuted}>
              Keeps every fact, tightens the wording, never adds links or attachments.
            </AppText>
          </View>
          <View style={{ gap: 6 }}>
            <AppText variant="caption" weight="600" color={colors.textMuted}>
              Tone
            </AppText>
            <View style={styles.optionWrap}>
              {tones.map((option) => (
                <Option
                  key={option.value}
                  label={option.label}
                  active={tone === option.value}
                  onPress={() => setTone(option.value)}
                />
              ))}
            </View>
          </View>
          <View style={{ gap: 6 }}>
            <AppText variant="caption" weight="600" color={colors.textMuted}>
              Length
            </AppText>
            <View style={styles.optionWrap}>
              {lengths.map((option) => (
                <Option
                  key={option.value}
                  label={option.label}
                  active={length === option.value}
                  onPress={() => setLength(option.value)}
                />
              ))}
            </View>
          </View>
          <Field
            label="Changes to apply (optional)"
            value={instructions}
            onChangeText={setInstructions}
            placeholder="e.g. shorter intro, focus on backend work, softer ask"
            helper="Describe what to change — these instructions are applied during polish. Leave blank to keep the current structure."
            multiline
            minHeight={84}
            maxLength={1000}
          />
          <Button
            size="sm"
            label="Apply polish"
            icon="sparkles"
            loading={polish.isPending}
            onPress={() => polish.mutate()}
          />
        </Card>
      ) : null}

      <View style={{ gap: 10 }}>
        <View style={{ gap: 2 }}>
          <AppText variant="label" weight="600">
            Follow-up
          </AppText>
          <AppText variant="caption" color={colors.textMuted}>
            Sent automatically once, seven days later. Two or three sentences, no links.
          </AppText>
        </View>
        <Field
          label="Follow-up subject"
          value={followUpSubject}
          onChangeText={setFollowUpSubject}
          placeholder="Re: the same thread"
        />
        <Field
          label="Follow-up message"
          value={followUpBody}
          onChangeText={setFollowUpBody}
          multiline
          minHeight={100}
          placeholder="A short, different-angle nudge…"
        />
      </View>

      <View style={{ gap: 8, paddingBottom: 8 }}>
        <Button
          size="lg"
          fullWidth
          label={send.isPending ? "Sending…" : "Send email"}
          icon="paper-plane"
          loading={send.isPending}
          disabled={!canSend || send.isPending}
          onPress={confirmSend}
        />
        <AppText variant="caption" color={colors.textFaint} align="center">
          {connected ? "Sends from your connected Gmail account." : "Connect Gmail in Settings to enable sending."}
        </AppText>
      </View>
    </View>
  );
}

function Option({ label, active, onPress }: { label: string; active: boolean; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={[styles.option, active && styles.optionActive]}>
      <AppText variant="caption" weight={active ? "700" : "500"} color={active ? colors.sageInk : colors.textMuted}>
        {label}
      </AppText>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  recipient: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    padding: 12,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceMuted,
    borderWidth: 1,
    borderColor: colors.lineSoft
  },
  bodyHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  actionRow: { flexDirection: "row", gap: 8 },
  optionWrap: { flexDirection: "row", flexWrap: "wrap", gap: 7 },
  option: {
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.surface
  },
  optionActive: { borderColor: colors.sage, backgroundColor: colors.sageSoft },
  sentIcon: {
    width: 54,
    height: 54,
    borderRadius: 20,
    backgroundColor: colors.sage,
    alignItems: "center",
    justifyContent: "center"
  }
});
