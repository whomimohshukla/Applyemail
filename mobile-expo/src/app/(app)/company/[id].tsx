import { useMemo, useState } from "react";
import { Alert, Linking, Pressable, StyleSheet, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, errorMessage } from "@/api/client";
import { leadsApi } from "@/api/endpoints";
import { qk } from "@/api/keys";
import type { CompanyDetail, EmailDraft, OutreachContact, OutreachMessageRecord } from "@/api/types";
import { useToast } from "@/providers/toast";
import { Screen } from "@/components/ui/screen";
import { AppText } from "@/components/ui/text";
import { Button } from "@/components/ui/button";
import { Card, SectionHeader } from "@/components/ui/card";
import { Field } from "@/components/ui/field";
import { Badge, toneForStatus } from "@/components/ui/badge";
import { Avatar } from "@/components/ui/avatar";
import { Segmented } from "@/components/ui/segmented";
import { EmptyState, ErrorState, SkeletonList } from "@/components/ui/states";
import { InlineNotice } from "@/components/notices";
import { EmailComposer } from "@/components/email-composer";
import { colors, radius } from "@/theme";
import { dateTime, hostOf, plural, relativeTime, truncate } from "@/lib/format";

type PersonPanel = { draft: EmailDraft; modelId?: string } | null;

export default function CompanyScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ id: string; contactId?: string }>();
  const leadId = String(params.id ?? "");
  const { notify } = useToast();
  const queryClient = useQueryClient();

  const [tab, setTab] = useState<"people" | "emails">("people");
  const [openContactId, setOpenContactId] = useState<string | null>(
    params.contactId ? String(params.contactId) : null
  );
  const [compose, setCompose] = useState<Record<string, PersonPanel>>({});
  const [emailDraft, setEmailDraft] = useState<Record<string, string>>({});
  const [phoneDraft, setPhoneDraft] = useState<Record<string, string>>({});
  const [draftContext, setDraftContext] = useState("");
  const [showEvidence, setShowEvidence] = useState(false);
  const [showDetails, setShowDetails] = useState(false);

  const detailQuery = useQuery({
    queryKey: qk.lead(leadId),
    queryFn: () => leadsApi.detail(leadId),
    enabled: Boolean(leadId)
  });

  const detail = detailQuery.data;
  const lead = detail?.lead;
  const contacts = detail?.contacts ?? [];
  const messages = useMemo(() => detail?.messages ?? [], [detail?.messages]);

  const messagesByContact = useMemo(() => {
    const map = new Map<string, OutreachMessageRecord[]>();
    for (const message of messages) {
      const list = map.get(message.contactId) ?? [];
      list.push(message);
      map.set(message.contactId, list);
    }
    return map;
  }, [messages]);

  const discover = useMutation({
    mutationFn: () => leadsApi.discover(leadId, { maxContacts: 6 }),
    onSuccess: (result) => {
      queryClient.setQueryData(qk.lead(leadId), result);
      const found = result.discovered ?? 0;
      const emails = result.emailsFound ?? 0;
      notify(
        found
          ? `Found ${plural(found, "person", "people")}${emails ? ` · ${plural(emails, "email")} verified` : ""}.`
          : "No new people were verified for this company.",
        found ? "success" : "info"
      );
      void queryClient.invalidateQueries({ queryKey: qk.leads });
    },
    onError: (error) => {
      if (error instanceof ApiError && error.isPremiumRequired) {
        notify("Full Access is needed to find contacts.", "info");
        return;
      }
      notify(errorMessage(error), "error");
    }
  });

  const setStatus = useMutation({
    mutationFn: (status: "NEW" | "WATCHING" | "CONTACTED" | "DISMISSED") => leadsApi.setStatus(leadId, status),
    onSuccess: (result) => {
      queryClient.setQueryData<CompanyDetail>(qk.lead(leadId), (current) =>
        current ? { ...current, lead: result.lead } : current
      );
      void queryClient.invalidateQueries({ queryKey: qk.leads });
      notify(`Marked as ${result.lead.status.toLowerCase()}.`, "success");
    },
    onError: (error) => notify(errorMessage(error), "error")
  });

  const findEmail = useMutation({
    mutationFn: (input: { contactId: string; email?: string }) =>
      leadsApi.findEmail(leadId, input.contactId, input.email ? { email: input.email } : {}),
    onSuccess: (result) => {
      queryClient.setQueryData<CompanyDetail>(qk.lead(leadId), (current) =>
        current ? { ...current, contacts: result.detail.contacts, messages: result.detail.messages } : current
      );
      setEmailDraft((current) => ({ ...current, [result.contact.id]: result.contact.email ?? "" }));
      notify(result.contact.email ? "Email saved." : "No email was found for this person.", result.contact.email ? "success" : "info");
    },
    onError: (error) => {
      if (error instanceof ApiError && error.isPremiumRequired) {
        notify("Full Access is needed to look up emails.", "info");
        return;
      }
      notify(errorMessage(error), "error");
    }
  });

  const savePhone = useMutation({
    mutationFn: (input: { contactId: string; phone: string }) =>
      leadsApi.savePhone(leadId, input.contactId, input.phone),
    onSuccess: (result) => {
      queryClient.setQueryData<CompanyDetail>(qk.lead(leadId), (current) =>
        current ? { ...current, contacts: result.detail.contacts } : current
      );
      notify("Phone saved.", "success");
    },
    onError: (error) => notify(errorMessage(error), "error")
  });

  const draft = useMutation({
    mutationFn: (contactId: string) => leadsApi.draft(leadId, contactId, detail?.modelId ?? undefined, draftContext.trim() || undefined),
    onSuccess: (result, contactId) => {
      setDraftContext("");
      setCompose((current) => ({ ...current, [contactId]: { draft: result.draft, modelId: result.modelId } }));
      setOpenContactId(contactId);
      notify("Draft ready. Make it yours.", "success");
    },
    onError: (error) => {
      if (error instanceof ApiError && error.isPremiumRequired) {
        notify("Full Access is needed to write emails.", "info");
        return;
      }
      notify(errorMessage(error), "error");
    }
  });

  const websiteUrl = lead?.website
    ? /^https?:\/\//i.test(lead.website)
      ? lead.website
      : `https://${lead.website}`
    : null;

  function openWebsite() {
    if (!websiteUrl) return;
    Linking.openURL(websiteUrl).catch(() => notify("Couldn't open that link.", "error"));
  }

  return (
    <Screen
      back
      title={lead?.name ?? "Company"}
      eyebrow="Company"
      subtitle={lead ? [lead.industry, lead.location].filter(Boolean).join(" · ") || hostOf(lead.website) : undefined}
      right={
        <Pressable
          onPress={() =>
            lead
              ? Alert.alert(lead.name, "What would you like to do?", [
                  { text: "Keep watching", onPress: () => setStatus.mutate("WATCHING") },
                  { text: "Mark contacted", onPress: () => setStatus.mutate("CONTACTED") },
                  { text: "Dismiss", style: "destructive", onPress: () => setStatus.mutate("DISMISSED") },
                  { text: "Cancel", style: "cancel" }
                ])
              : undefined
          }
          style={styles.menuButton}
          hitSlop={6}
        >
          <Ionicons name="ellipsis-horizontal" size={18} color={colors.ink} />
        </Pressable>
      }
      refreshing={detailQuery.isRefetching}
      onRefresh={() => detailQuery.refetch()}
    >
      {detailQuery.isLoading ? (
        <>
          <SkeletonList rows={1} height={160} />
          <SkeletonList rows={3} height={90} />
        </>
      ) : detailQuery.isError ? (
        <ErrorState message={errorMessage(detailQuery.error)} onRetry={() => detailQuery.refetch()} />
      ) : !detail || !lead ? (
        <EmptyState icon="briefcase-outline" title="Company not found" body="It may have been removed." />
      ) : (
        <>
          <Card style={{ gap: 12 }}>
            <View style={{ flexDirection: "row", gap: 12, alignItems: "center" }}>
              <Avatar name={lead.name} size={46} url={lead.enrichment?.logoUrl} />
              <View style={{ flex: 1, gap: 3 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
                  <AppText variant="headline" numberOfLines={1} style={{ flexShrink: 1 }}>
                    {lead.name}
                  </AppText>
                  <Badge label={lead.status.toLowerCase()} tone={toneForStatus(lead.status)} />
                </View>
                <Pressable onPress={openWebsite} disabled={!websiteUrl} hitSlop={4}>
                  <AppText variant="caption" color={websiteUrl ? colors.sageDeep : colors.textMuted} numberOfLines={1}>
                    {hostOf(lead.website) || "No verified website"}
                  </AppText>
                </Pressable>
              </View>
              {typeof lead.score === "number" ? (
                <View style={styles.score}>
                  <AppText style={{ fontSize: 15, fontWeight: "700", color: colors.goldInk }}>{lead.score}</AppText>
                  <AppText style={{ fontSize: 8.5, color: colors.goldInk, letterSpacing: 0.4 }}>FIT</AppText>
                </View>
              ) : null}
            </View>

            {lead.description ? (
              <AppText variant="caption" color={colors.text} style={{ lineHeight: 19 }}>
                {lead.description}
              </AppText>
            ) : null}

            <View style={styles.factWrap}>
              {lead.teamSize ? <Fact icon="people-outline" label={`${lead.teamSize} people`} /> : null}
              {lead.remoteFriendly ? <Fact icon="globe-outline" label="Remote friendly" /> : null}
              {lead.enrichment?.fundingStage ? (
                <Fact icon="trending-up-outline" label={lead.enrichment.fundingStage} />
              ) : null}
              {lead.enrichment?.ycBatch ? <Fact icon="school-outline" label={`YC ${lead.enrichment.ycBatch}`} /> : null}
              {lead.timesFound > 1 ? <Fact icon="repeat-outline" label={`Seen ${lead.timesFound}×`} /> : null}
            </View>

            {lead.fitReason ? (
              <View style={styles.fitBox}>
                <AppText variant="caption" weight="700" color={colors.sageDeep}>
                  Why it fits
                </AppText>
                <AppText variant="caption" color={colors.text} style={{ lineHeight: 18 }}>
                  {lead.fitReason}
                </AppText>
              </View>
            ) : null}

            <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
              <Button
                size="sm"
                label={discover.isPending ? "Finding people…" : "Find people"}
                icon="people"
                loading={discover.isPending}
                onPress={() => discover.mutate()}
              />
              <Button
                size="sm"
                variant="secondary"
                label="Details"
                icon="information-circle-outline"
                onPress={() => setShowDetails((value) => !value)}
              />
              {websiteUrl ? (
                <Button size="sm" variant="ghost" label="Visit" icon="open-outline" onPress={openWebsite} />
              ) : null}
            </View>
            <AppText variant="caption" color={colors.textFaint}>
              {detail.resumeFileName ? `Signature and resume: ${detail.resumeFileName}` : "Add a resume to attach it to sends."}
            </AppText>
          </Card>

          {showDetails ? (
            <Card tone="inset" style={{ gap: 12 }}>
              {lead.enrichment?.founders?.length ? (
                <View style={{ gap: 5 }}>
                  <AppText variant="caption" weight="700">
                    Founders
                  </AppText>
                  {lead.enrichment.founders.map((founder) => (
                    <AppText key={`${founder.name}-${founder.role}`} variant="caption" color={colors.textMuted}>
                      {founder.name} · {founder.role}
                    </AppText>
                  ))}
                </View>
              ) : null}
              {lead.enrichment?.investors?.length ? (
                <View style={{ gap: 5 }}>
                  <AppText variant="caption" weight="700">
                    Investors
                  </AppText>
                  <AppText variant="caption" color={colors.textMuted}>
                    {lead.enrichment.investors.join(", ")}
                  </AppText>
                </View>
              ) : null}
              {lead.evidence?.length ? (
                <View style={{ gap: 6 }}>
                  <Pressable onPress={() => setShowEvidence((value) => !value)} style={styles.evidenceToggle}>
                    <AppText variant="caption" weight="700" style={{ flex: 1 }}>
                      Evidence · {lead.evidence.length}
                    </AppText>
                    <Ionicons name={showEvidence ? "chevron-up" : "chevron-down"} size={13} color={colors.textFaint} />
                  </Pressable>
                  {showEvidence
                    ? lead.evidence.map((source) => (
                        <View key={source.url} style={{ gap: 1 }}>
                          <AppText variant="caption" weight="600" numberOfLines={2}>
                            {source.title}
                          </AppText>
                          <AppText variant="caption" color={colors.sageDeep} numberOfLines={1} style={{ fontSize: 10.5 }}>
                            {hostOf(source.url)}
                          </AppText>
                        </View>
                      ))
                    : null}
                </View>
              ) : null}
              <View style={{ gap: 4 }}>
                <AppText variant="caption" weight="700">
                  Source
                </AppText>
                <AppText variant="caption" color={colors.textMuted}>
                  First seen {relativeTime(lead.firstSeenAt)} · last {relativeTime(lead.lastSeenAt)}
                </AppText>
              </View>
            </Card>
          ) : null}

          {detail.emailLocked ? (
            <InlineNotice
              tone="gold"
              icon="lock-closed-outline"
              title="Contact details are locked"
              body="Full Access reveals verified emails and phone numbers and enables sending."
              action={<Button size="sm" label="See Full Access" onPress={() => router.push("/billing")} />}
            />
          ) : null}

          {detail.contactOutSandbox ? (
            <InlineNotice
              tone="orange"
              icon="flask-outline"
              title="ContactOut sandbox key"
              body="Emails from the sandbox are not real. Replace the key in Settings for live lookups."
            />
          ) : null}

          <Segmented
            options={[
              { value: "people", label: "People", count: contacts.length },
              { value: "emails", label: "Emails", count: messages.length }
            ]}
            value={tab}
            onChange={setTab}
          />

          {tab === "people" ? (
            contacts.length === 0 ? (
              <EmptyState
                icon="people-outline"
                title="No people yet"
                body="Find named people at this company from public sources, then verify the best email."
                action={{ label: discover.isPending ? "Finding…" : "Find people", onPress: () => discover.mutate() }}
              />
            ) : (
              <View style={{ gap: 10 }}>
                <Field
                  label="Intro context (optional)"
                  value={draftContext}
                  onChangeText={setDraftContext}
                  placeholder="e.g. I contacted Laura Beatty about the role — her auto-reply asked me to contact you."
                  helper="Anything true to open with: a prior contact, auto-reply, referral, or exact role. Leave blank for a direct intro — or add it later in Polish."
                  multiline
                  minHeight={72}
                  maxLength={1000}
                />
                {contacts.map((contact) => (
                  <ContactCard
                    key={contact.id}
                    contact={contact}
                    open={openContactId === contact.id}
                    onToggle={() => setOpenContactId(openContactId === contact.id ? null : contact.id)}
                    messages={messagesByContact.get(contact.id) ?? []}
                    emailValue={emailDraft[contact.id] ?? contact.email ?? ""}
                    phoneValue={phoneDraft[contact.id] ?? contact.phoneNumber ?? ""}
                    onEmailChange={(value) => setEmailDraft((current) => ({ ...current, [contact.id]: value }))}
                    onPhoneChange={(value) => setPhoneDraft((current) => ({ ...current, [contact.id]: value }))}
                    onSaveEmail={(value) => findEmail.mutate({ contactId: contact.id, email: value })}
                    onLookupEmail={() => findEmail.mutate({ contactId: contact.id })}
                    onSavePhone={(value) => savePhone.mutate({ contactId: contact.id, phone: value })}
                    emailBusy={findEmail.isPending && findEmail.variables?.contactId === contact.id}
                    phoneBusy={savePhone.isPending}
                    onDraft={() => draft.mutate(contact.id)}
                    drafting={draft.isPending && draft.variables === contact.id}
                    compose={compose[contact.id] ?? null}
                    onComposerClose={() => setCompose((current) => ({ ...current, [contact.id]: null }))}
                    leadId={leadId}
                    companyName={lead.name}
                    emailLocked={detail.emailLocked}
                    contactOutConfigured={detail.contactOutConfigured}
                  />
                ))}
              </View>
            )
          ) : messages.length === 0 ? (
            <EmptyState
              icon="mail-outline"
              title="No emails yet"
              body="Write to someone in the People tab and the sent email will appear here."
              action={{ label: "See people", onPress: () => setTab("people") }}
            />
          ) : (
            <View style={{ gap: 10 }}>
              {messages.map((message) => (
                <MessageCard key={message.id} message={message} />
              ))}
            </View>
          )}

          <SectionHeader title="Company list" />
          <View style={{ flexDirection: "row", gap: 7, flexWrap: "wrap", paddingBottom: 8 }}>
            {(["WATCHING", "CONTACTED", "DISMISSED"] as const).map((status) => {
              const active = lead.status === status;
              return (
                <Pressable
                  key={status}
                  onPress={() => setStatus.mutate(active ? "NEW" : status)}
                  disabled={setStatus.isPending}
                  style={[styles.statusChip, active && styles.statusChipActive]}
                >
                  <AppText
                    variant="caption"
                    weight={active ? "700" : "500"}
                    color={active ? colors.sageInk : colors.textMuted}
                    style={{ fontSize: 11 }}
                  >
                    {active ? "✓ " : ""}
                    {status.toLowerCase()}
                  </AppText>
                </Pressable>
              );
            })}
          </View>
        </>
      )}
    </Screen>
  );
}

function Fact({ icon, label }: { icon: keyof typeof Ionicons.glyphMap; label: string }) {
  return (
    <View style={styles.fact}>
      <Ionicons name={icon} size={12} color={colors.textMuted} />
      <AppText variant="caption" color={colors.textMuted} style={{ fontSize: 11 }}>
        {label}
      </AppText>
    </View>
  );
}

function ContactCard({
  contact,
  open,
  onToggle,
  messages,
  emailValue,
  phoneValue,
  onEmailChange,
  onPhoneChange,
  onSaveEmail,
  onLookupEmail,
  onSavePhone,
  emailBusy,
  phoneBusy,
  onDraft,
  drafting,
  compose,
  onComposerClose,
  leadId,
  companyName,
  emailLocked,
  contactOutConfigured
}: {
  contact: OutreachContact;
  open: boolean;
  onToggle: () => void;
  messages: OutreachMessageRecord[];
  emailValue: string;
  phoneValue: string;
  onEmailChange: (value: string) => void;
  onPhoneChange: (value: string) => void;
  onSaveEmail: (value: string) => void;
  onLookupEmail: () => void;
  onSavePhone: (value: string) => void;
  emailBusy: boolean;
  phoneBusy: boolean;
  onDraft: () => void;
  drafting: boolean;
  compose: PersonPanel;
  onComposerClose: () => void;
  leadId: string;
  companyName: string;
  emailLocked: boolean;
  contactOutConfigured: boolean;
}) {
  const locked = emailLocked || contact.emailLocked;
  const confidence =
    typeof contact.confidence === "number" ? `${Math.round(contact.confidence * 100)}% confidence` : null;

  return (
    <Card style={{ gap: 10 }}>
      <Pressable onPress={onToggle} style={styles.personTop}>
        <Avatar name={contact.fullName} size={40} />
        <View style={{ flex: 1, gap: 2 }}>
          <AppText variant="label" weight="600" numberOfLines={1}>
            {contact.fullName}
          </AppText>
          <AppText variant="caption" color={colors.textMuted} numberOfLines={1}>
            {[contact.position, confidence].filter(Boolean).join(" · ") || "Role unknown"}
          </AppText>
        </View>
        {locked ? <Badge label="Locked" tone="neutral" /> : contact.email ? <Badge label="Email" tone="success" dot /> : <Badge label="No email" tone="gold" />}
        <Ionicons name={open ? "chevron-up" : "chevron-down"} size={15} color={colors.textFaint} />
      </Pressable>

      {contact.linkedinUrl && !locked ? (
        <Pressable
          onPress={() => Linking.openURL(contact.linkedinUrl!).catch(() => undefined)}
          style={styles.linkRow}
        >
          <Ionicons name="logo-linkedin" size={14} color={colors.sageDeep} />
          <AppText variant="caption" color={colors.sageDeep} numberOfLines={1}>
            {contact.linkedinUrl.replace(/^https?:\/\/(www\.)?/i, "")}
          </AppText>
        </Pressable>
      ) : null}

      {open ? (
        <View style={{ gap: 12, paddingTop: 4 }}>
          {locked ? (
            <InlineNotice
              tone="gold"
              icon="lock-closed-outline"
              title="Upgrade to reveal this contact"
              body="Full Access unlocks verified emails, phones and sending."
            />
          ) : (
            <>
              <Field
                label="Email"
                value={emailValue}
                onChangeText={onEmailChange}
                placeholder="name@company.com"
                keyboardType="email-address"
                autoCapitalize="none"
                autoCorrect={false}
                right={
                  emailBusy ? null : emailValue ? (
                    <Pressable onPress={() => onSaveEmail(emailValue.trim())} hitSlop={8}>
                      <AppText variant="caption" weight="700" color={colors.sageDeep}>
                        Save
                      </AppText>
                    </Pressable>
                  ) : (
                    <Pressable onPress={onLookupEmail} hitSlop={8}>
                      <AppText variant="caption" weight="700" color={colors.sageDeep}>
                        Look up
                      </AppText>
                    </Pressable>
                  )
                }
                helper={
                  contact.emailVerified
                    ? "Verified from public sources."
                    : "You can paste an address you already know."
                }
              />
              <Field
                label="Phone"
                value={phoneValue}
                onChangeText={onPhoneChange}
                placeholder="+91…"
                keyboardType="phone-pad"
                right={
                  phoneValue ? (
                    <Pressable onPress={() => onSavePhone(phoneValue.trim())} hitSlop={8}>
                      <AppText variant="caption" weight="700" color={colors.sageDeep}>
                        Save
                      </AppText>
                    </Pressable>
                  ) : null
                }
              />
              <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
                <Button
                  size="sm"
                  label={drafting ? "Writing…" : compose ? "Rewrite email" : "Write email"}
                  icon="create-outline"
                  loading={drafting}
                  onPress={onDraft}
                />
                <Button
                  size="sm"
                  variant="secondary"
                  label={emailBusy ? "Looking…" : "Find email"}
                  icon="search-outline"
                  loading={emailBusy}
                  onPress={onLookupEmail}
                />
                {phoneBusy ? <Button size="sm" variant="ghost" label="Saving phone…" loading disabled /> : null}
              </View>
              {!contactOutConfigured ? (
                <AppText variant="caption" color={colors.textFaint}>
                  Add a ContactOut key in Settings to look up emails and phones automatically.
                </AppText>
              ) : null}

              {compose ? (
                <View style={{ gap: 12, paddingTop: 6, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.lineSoft }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <AppText variant="label" weight="600" style={{ flex: 1 }}>
                      Email to {contact.fullName.split(" ")[0]}
                    </AppText>
                    <Button size="sm" variant="ghost" label="Close" onPress={onComposerClose} />
                  </View>
                  <EmailComposer
                    leadId={leadId}
                    contactId={contact.id}
                    recipientName={contact.fullName}
                    recipientEmail={contact.email ?? emailValue}
                    companyName={companyName}
                    draft={compose.draft}
                    onSent={onComposerClose}
                  />
                </View>
              ) : null}
            </>
          )}

          {messages.length ? (
            <View style={{ gap: 8, paddingTop: 6, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.lineSoft }}>
              <AppText variant="caption" weight="700" color={colors.textMuted}>
                History
              </AppText>
              {messages.map((message) => (
                <View key={message.id} style={styles.historyRow}>
                  <Ionicons
                    name={message.status === "SENT" ? "checkmark-circle" : "time-outline"}
                    size={14}
                    color={message.status === "SENT" ? colors.success : colors.goldInk}
                  />
                  <View style={{ flex: 1, gap: 1 }}>
                    <AppText variant="caption" weight="600" numberOfLines={1}>
                      {message.subject}
                    </AppText>
                    <AppText variant="caption" color={colors.textFaint} style={{ fontSize: 10.5 }}>
                      {message.status.toLowerCase()} · {message.sentAt ? dateTime(message.sentAt) : relativeTime(message.createdAt)}
                      {message.followUps?.[0]
                        ? ` · follow-up ${message.followUps[0].status.toLowerCase()}`
                        : ""}
                    </AppText>
                  </View>
                </View>
              ))}
            </View>
          ) : null}
        </View>
      ) : null}
    </Card>
  );
}

function MessageCard({ message }: { message: OutreachMessageRecord }) {
  const [open, setOpen] = useState(false);

  return (
    <Card style={{ gap: 8 }}>
      <Pressable onPress={() => setOpen((value) => !value)} style={{ gap: 5 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <View style={{ flex: 1, gap: 2 }}>
            <AppText variant="label" weight="600" numberOfLines={1}>
              {message.subject}
            </AppText>
            <AppText variant="caption" color={colors.textMuted} numberOfLines={1}>
              {message.contact.fullName} · {message.sentAt ? dateTime(message.sentAt) : relativeTime(message.createdAt)}
            </AppText>
          </View>
          <Badge label={message.status.toLowerCase()} tone={toneForStatus(message.status)} />
          <Ionicons name={open ? "chevron-up" : "chevron-down"} size={14} color={colors.textFaint} />
        </View>
        {open ? (
          <AppText variant="caption" color={colors.text} style={{ lineHeight: 19, marginTop: 4 }}>
            {truncate(message.body, 2200)}
          </AppText>
        ) : null}
      </Pressable>
      {message.followUps?.length ? (
        <View style={{ gap: 3, paddingTop: 7, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.lineSoft }}>
          {message.followUps.map((followUp) => (
            <AppText key={followUp.id} variant="caption" color={colors.textMuted} style={{ fontSize: 10.5 }}>
              Follow-up · {followUp.status.toLowerCase()} · {dateTime(followUp.scheduledFor)}
            </AppText>
          ))}
        </View>
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({
  menuButton: {
    width: 36,
    height: 36,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line,
    alignItems: "center",
    justifyContent: "center"
  },
  score: {
    width: 44,
    height: 44,
    borderRadius: 14,
    backgroundColor: colors.goldSoft,
    borderWidth: 1,
    borderColor: "#F2E3B4",
    alignItems: "center",
    justifyContent: "center",
    gap: -1
  },
  factWrap: { flexDirection: "row", flexWrap: "wrap", gap: 7 },
  fact: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceMuted,
    borderWidth: 1,
    borderColor: colors.lineSoft
  },
  fitBox: {
    gap: 4,
    padding: 11,
    borderRadius: radius.md,
    backgroundColor: colors.sageSoft,
    borderWidth: 1,
    borderColor: "#DDE6CC"
  },
  evidenceToggle: { flexDirection: "row", alignItems: "center", gap: 6 },
  personTop: { flexDirection: "row", alignItems: "center", gap: 10 },
  linkRow: { flexDirection: "row", alignItems: "center", gap: 5 },
  historyRow: { flexDirection: "row", gap: 7, alignItems: "flex-start" },
  statusChip: {
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line
  },
  statusChipActive: { backgroundColor: colors.sageSoft, borderColor: colors.sage }
});
