import { z } from 'zod';

export const locales = ['en', 'nb'] as const;
export const themes = ['light', 'dark', 'system'] as const;
export const avatarKeys = ['avatar-01','avatar-02','avatar-03','avatar-04','avatar-05','avatar-06'] as const;
export const personColorTokens = ['teal','blue','violet','rose','amber','green','coral','orange','lime','cyan','sky','indigo'] as const;
export const PLAN_PDF_MAX_BYTES = 20 * 1024 * 1024;
export const ageGroups = ['adult', 'teen', 'child', 'unspecified'] as const;
export const rolePresets = ['installation_admin', 'household_admin', 'member', 'limited'] as const;
export const capabilities = [
  'installation.manage', 'household.view', 'household.manage', 'people.manage',
  'account.manage', 'capability.manage', 'message.create.household',
  'message.publish.display', 'message.schedule', 'message.manage.household',
  'display.manage'
] as const;
export type Capability = (typeof capabilities)[number];
export type Locale = (typeof locales)[number];
export type Theme = (typeof themes)[number];

export const roleCapabilityPresets: Record<(typeof rolePresets)[number], Capability[]> = {
  installation_admin: [...capabilities],
  household_admin: capabilities.filter((value) => value !== 'installation.manage'),
  member: ['household.view', 'message.create.household', 'message.publish.display', 'message.schedule'],
  limited: ['household.view']
};

export const emailSchema = z.string().trim().toLowerCase().email().max(254);
export const passwordSchema = z.string().max(128).transform((value)=>value.normalize('NFKC')).pipe(
  z.string().min(8).max(128)
    .regex(/\p{Lu}/u, 'password_uppercase_required')
    .regex(/\p{Nd}/u, 'password_number_required')
);
export const uuidSchema = z.string().uuid();
export const localeSchema = z.enum(locales);
export const themeSchema = z.enum(themes);
export const rolePresetSchema = z.enum(rolePresets);
export const capabilitySchema = z.enum(capabilities);
export const nameSchema = z.string().trim().min(1).max(80);
export const birthDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value && value >= '1900-01-01' && value <= new Date().toISOString().slice(0, 10);
});

export const claimSchema = z.object({
  claimToken: z.string().min(32).max(256),
  owner: z.object({ displayName: nameSchema, email: emailSchema, password: passwordSchema }),
  household: z.object({ name: nameSchema, timezone: z.string().min(1).max(80), locale: localeSchema.default('nb') }),
  preferences: z.object({ locale: localeSchema.default('nb'), theme: themeSchema })
}).strict();

export const loginSchema = z.object({ email: emailSchema, password: z.string().min(1).max(128) }).strict();
export const preferencesSchema = z.object({ locale: localeSchema.optional(), theme: themeSchema.optional() }).strict()
  .refine((value) => value.locale !== undefined || value.theme !== undefined);

export const personCreateSchema = z.object({
  displayName: nameSchema,
  avatarKey: z.enum(avatarKeys).nullable().optional(),
  birthDate: birthDateSchema.nullable().optional(),
  ageGroup: z.enum(ageGroups).optional(),
  rolePreset: rolePresetSchema,
  capabilities: z.array(capabilitySchema).optional(),
  displayIds: z.array(uuidSchema).default([]),
  login: z.object({
    email: emailSchema,
    loginMethod: z.enum(['password','invitation']).default('password'),
    password: passwordSchema.optional(),
    locale: localeSchema.default('nb'),
    theme: themeSchema.default('system')
  }).strict().refine((value) => value.loginMethod === 'invitation' ? value.password === undefined : value.password !== undefined, 'password_method_mismatch').optional(),
  confirmInstallationOwner: z.literal(true).optional()
}).strict().refine((value) => value.rolePreset !== 'installation_admin' || value.confirmInstallationOwner === true, 'installation_owner_confirmation_required');

export const personUpdateSchema = z.object({
  displayName: nameSchema.optional(),
  avatarKey: z.enum(avatarKeys).nullable().optional(),
  colorToken: z.enum(personColorTokens).optional(),
  birthDate: birthDateSchema.nullable().optional(),
  ageGroup: z.enum(ageGroups).optional(),
  expectedRevision: z.number().int().positive()
}).strict().refine((value) => value.displayName !== undefined || value.avatarKey !== undefined || value.colorToken !== undefined || value.birthDate !== undefined || value.ageGroup !== undefined);

export const personPhotoCropSchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  width: z.number().gt(0).max(1),
  height: z.number().gt(0).max(1)
}).strict().refine((value) => value.x + value.width <= 1 && value.y + value.height <= 1, 'crop_out_of_bounds');

export const personPhotoUploadSchema = z.object({
  imageBase64: z.string().min(4).max(14_000_000).regex(/^[A-Za-z0-9+/]+={0,2}$/, 'image_base64_invalid'),
  expectedPhotoRevision: z.number().int().nonnegative(),
  crop: personPhotoCropSchema.optional()
}).strict();

export const personPhotoRevisionSchema = z.object({
  expectedPhotoRevision: z.number().int().positive()
}).strict();

const loginSetupSchema = z.object({
  email: emailSchema,
  loginMethod: z.enum(['password','invitation']).default('password'),
  password: passwordSchema.optional(),
  locale: localeSchema.default('nb'),
  theme: themeSchema.default('system')
}).strict().refine((value) => value.loginMethod === 'invitation' ? value.password === undefined : value.password !== undefined, 'password_method_mismatch');

export const personAccountCreateSchema = z.object({
  login: loginSetupSchema,
  rolePreset: rolePresetSchema,
  capabilities: z.array(capabilitySchema).optional(),
  displayIds: z.array(uuidSchema).default([]),
  expectedRevision: z.number().int().positive(),
  confirmInstallationOwner: z.literal(true).optional()
}).strict().refine((value) => value.rolePreset !== 'installation_admin' || value.confirmInstallationOwner === true, 'installation_owner_confirmation_required');

export const membershipUpdateSchema = z.object({
  rolePreset: rolePresetSchema,
  capabilities: z.array(capabilitySchema),
  displayIds: z.array(uuidSchema).default([]),
  expectedRevision: z.number().int().positive(),
  confirmInstallationOwner: z.literal(true).optional()
}).strict();

export const accountStatusUpdateSchema = z.object({
  disabled: z.boolean(),
  expectedRevision: z.number().int().positive()
}).strict();

export const passwordChangeSchema = z.object({ currentPassword: z.string().min(1).max(128), newPassword: passwordSchema }).strict();
export const invitationAcceptSchema = z.object({ token: z.string().min(32).max(256), password: passwordSchema }).strict();
export const invitationReissueSchema = z.object({ expectedRevision: z.number().int().positive() }).strict();
export const householdSettingsUpdateSchema = z.object({
  showUpcomingBirthday: z.boolean(),
  expectedRevision: z.number().int().positive()
}).strict();

const isoInstant = z.string().datetime({ offset: true });
export const messageCreateSchema = z.object({
  body: z.string().trim().min(1).max(1000),
  importance: z.enum(['normal', 'attention']).default('normal'),
  audience: z.object({
    household: z.boolean().default(false),
    personIds: z.array(uuidSchema).max(50).default([]),
    displayIds: z.array(uuidSchema).max(50).default([])
  }).strict().refine((a) => a.household || a.personIds.length > 0 || a.displayIds.length > 0, 'audience_required'),
  publishAt: isoInstant.optional(),
  expiresAt: isoInstant,
  idempotencyKey: z.string().min(8).max(128)
}).strict();

export const messageUpdateSchema = z.object({
  body: z.string().trim().min(1).max(1000).optional(),
  importance: z.enum(['normal', 'attention']).optional(),
  audience: z.object({ household: z.boolean().default(false), personIds: z.array(uuidSchema).max(50).default([]), displayIds: z.array(uuidSchema).max(50).default([]) }).strict().optional(),
  publishAt: isoInstant.optional(),
  expiresAt: isoInstant.optional(),
  expectedRevision: z.number().int().positive()
}).strict();

export const displayMessageCreateSchema = z.object({
  body: z.string().trim().min(1).max(1000),
  importance: z.enum(['normal', 'attention']).default('normal'),
  audience: z.object({
    personIds: z.array(uuidSchema).max(50).default([]),
    displayIds: z.array(uuidSchema).max(50).default([])
  }).strict().refine((value) => value.personIds.length > 0 || value.displayIds.length > 0, 'audience_required'),
  publishAt: isoInstant.optional(),
  expiresAt: isoInstant,
  idempotencyKey: z.string().min(8).max(128)
}).strict();

export const displayActionPolicyUpdateSchema = z.object({
  expectedRevision: z.number().int().positive(),
  messageCreate: z.boolean(),
  messageSchedule: z.boolean(),
  groceryWrite: z.boolean(),
  dinnerWrite: z.boolean(),
  photoUpload: z.boolean(),
  homeAssistantControl: z.boolean(),
  personIds: z.array(uuidSchema).max(50).refine((value) => new Set(value).size === value.length, 'duplicate_person'),
  displayIds: z.array(uuidSchema).max(50).refine((value) => new Set(value).size === value.length, 'duplicate_display')
}).strict();

const boardRequestKey = z.string().min(8).max(128);
export const groceryCreateSchema = z.object({ label: z.string().trim().min(1).max(120), checked: z.boolean(), requestKey: boardRequestKey }).strict();
export const groceryUpdateSchema = z.object({ label: z.string().trim().min(1).max(120).optional(), checked: z.boolean().optional(), expectedRevision: z.number().int().positive(), requestKey: boardRequestKey }).strict().refine((value)=>value.label!==undefined||value.checked!==undefined,'grocery_change_required');
export const groceryDeleteSchema = z.object({ expectedRevision: z.number().int().positive(), requestKey: boardRequestKey }).strict();
export const dinnerOptionCreateSchema = z.object({ title: z.string().trim().min(1).max(80), emoji: z.string().trim().min(1).max(16), requestKey: boardRequestKey }).strict();
export const dinnerOptionUpdateSchema = z.object({ title: z.string().trim().min(1).max(80).optional(), emoji: z.string().trim().min(1).max(16).optional(), expectedRevision: z.number().int().positive(), requestKey: boardRequestKey }).strict().refine((value)=>value.title!==undefined||value.emoji!==undefined,'dinner_option_change_required');
export const dinnerAssignmentSchema = z.object({ optionId: uuidSchema.nullable(), expectedRevision: z.number().int().nonnegative(), requestKey: boardRequestKey }).strict();
export const displayBoardReadGrantSchema = z.object({ expectedRevision: z.number().int().positive(), groceryRead: z.boolean(), dinnerRead: z.boolean() }).strict();
export const displayPlanGrantSchema = z.object({
  expectedRevision: z.number().int().positive(), summaryRead: z.boolean(), originalRead: z.boolean()
}).strict().refine((value)=>!value.originalRead||value.summaryRead,{path:['originalRead'],message:'plan_original_requires_summary'});
export const planUploadCredentialCreateSchema=z.object({name:nameSchema}).strict();
export const planUploadCredentialRevokeSchema=z.object({expectedRevision:z.number().int().positive()}).strict();
export const planKindCreateSchema=z.object({key:z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9_-]{0,39}$/),nameNb:nameSchema,nameEn:nameSchema,retentionMonths:z.number().int().min(1).max(120).nullable()}).strict();
export const planKindUpdateSchema=planKindCreateSchema.omit({key:true}).extend({expectedRevision:z.number().int().positive()}).strict();
export const planDeleteSchema=z.object({expectedRevision:z.number().int().positive()}).strict();
export type DisplayPlanGrant=z.infer<typeof displayPlanGrantSchema>;
export type PlanKindCreate=z.infer<typeof planKindCreateSchema>;
export type PlanKindUpdate=z.infer<typeof planKindUpdateSchema>;

export const pairingStartSchema = z.object({ verifierHash: z.string().regex(/^[a-f0-9]{64}$/) }).strict();
export const pairingApproveSchema = z.object({
  code: z.string().regex(/^\d{6}$/), name: nameSchema, locale: localeSchema.optional(), theme: themeSchema.optional(),
  setupId: uuidSchema.optional(),
  privacyMode: z.boolean().default(false), allowedContent: z.enum(['household_messages']).default('household_messages')
}).strict();
export const pairingRedeemSchema = z.object({ pairingId: uuidSchema, verifier: z.string().min(43).max(256) }).strict();
export const displayReconnectApproveSchema = z.object({code:z.string().regex(/^\d{6}$/),expectedCredentialGeneration:z.number().int().positive()}).strict();
export const displayDisconnectSchema = z.object({}).strict();
const displaySetupIdsSchema = z.array(uuidSchema).max(100)
  .refine((value) => new Set(value).size === value.length, 'duplicate_display_setup_id');
export const displayUpdateSchema = z.object({
  setupId: uuidSchema.optional(),locale: localeSchema.nullable().optional(), theme: themeSchema.nullable().optional(), privacyMode: z.boolean().optional(),
  externalItemsEnabled: z.boolean().optional(), revoked: z.literal(true).optional(),
  profilePersonIds: displaySetupIdsSchema.optional(),birthdayPersonIds:displaySetupIdsSchema.optional(),
  birthdayMode:z.enum(['off','all']).optional(),personIdsOverride:displaySetupIdsSchema.nullable().optional()
}).strict().refine((value) => Object.keys(value).length > 0)
  .refine((value)=>!(value.birthdayMode!==undefined&&value.birthdayPersonIds!==undefined),'conflicting_birthday_policy');

export const displaySetupCards = ['household_messages','new_message','family_layout','external_items','worth_remembering','today','tomorrow','people','week','next','groceries','dinners','photos','home_assistant','plans'] as const;
const displaySetupCardSchema = z.enum(displaySetupCards);
const displaySetupCardListSchema = z.array(displaySetupCardSchema).max(displaySetupCards.length)
  .refine((value) => new Set(value).size === value.length, 'duplicate_display_setup_card');
const displaySetupFieldsSchema = z.object({
  name: nameSchema,
  cards: displaySetupCardListSchema.default(['household_messages','family_layout','external_items']),
  cardOrder: displaySetupCardListSchema.default(['household_messages','family_layout','external_items']),
  familyLayoutEnabled: z.boolean().default(true),
  allSources: z.boolean().default(false),
  allSensors: z.boolean().default(false),
  personIds: displaySetupIdsSchema.default([]),
  sourceIds: displaySetupIdsSchema.default([]),
  calendarSourceIds: displaySetupIdsSchema.default([]),
  sensorIds: displaySetupIdsSchema.default([]),
  albumIds: displaySetupIdsSchema.default([]),
  backgroundId: uuidSchema.nullable().default(null),
  locale: localeSchema,
  theme: themeSchema.default('system')
}).strict();
function refineDisplaySetup(value: z.infer<typeof displaySetupFieldsSchema>, context: z.RefinementCtx): void {
  if (value.cardOrder.length !== value.cards.length || value.cardOrder.some((card) => !value.cards.includes(card))) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['cardOrder'], message: 'card_order_must_match_cards' });
  }
}
export const displaySetupCreateSchema = displaySetupFieldsSchema.superRefine(refineDisplaySetup);
export const displaySetupUpdateSchema = displaySetupFieldsSchema.extend({ expectedRevision: z.number().int().positive() }).strict().superRefine(refineDisplaySetup);
export const displaySetupPreviewSchema = z.object({setupId:uuidSchema.optional(),draft:displaySetupCreateSchema.optional()}).strict().refine(value=>Boolean(value.setupId)!==Boolean(value.draft),'exactly_one_preview_source_required');
export const displayPreviewSelectionSchema = z.object({cards:displaySetupCardListSchema,familyLayoutEnabled:z.boolean(),allSources:z.boolean(),allSensors:z.boolean(),personIds:displaySetupIdsSchema,sourceIds:displaySetupIdsSchema,calendarSourceIds:displaySetupIdsSchema,sensorIds:displaySetupIdsSchema,albumIds:displaySetupIdsSchema,backgroundId:uuidSchema.nullable()}).strict();

export const mediaAlbumCreateSchema=z.object({name:nameSchema,kind:z.enum(['photos','backgrounds']).default('photos')}).strict();
export const mediaAlbumUpdateSchema=z.object({expectedRevision:z.number().int().positive(),name:nameSchema}).strict();
export const mediaAlbumGrantSchema=z.object({expectedRevision:z.number().int().positive(),membershipId:uuidSchema.nullable(),householdWide:z.boolean(),canRead:z.boolean(),canUpload:z.boolean(),canManage:z.boolean(),revoke:z.boolean().default(false)}).strict().refine(value=>value.revoke||value.canRead||value.canUpload||value.canManage,{path:['canRead'],message:'media_grant_requires_permission'}).refine(value=>(value.householdWide&&value.membershipId===null)||(!value.householdWide&&value.membershipId!==null),{path:['membershipId'],message:'invalid_media_grant_target'});
export const mediaDisplayGrantSchema=z.object({expectedRevision:z.number().int().positive().nullable(),canRead:z.boolean(),canUpload:z.boolean(),revoke:z.boolean().default(false)}).strict().refine(value=>value.revoke||value.canRead||value.canUpload,{path:['canRead'],message:'media_grant_requires_permission'});
export const mediaAssetUploadSchema=z.object({title:nameSchema.max(120),description:z.string().max(500).default(''),imageBase64:z.string().min(4).max(14_000_000).regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/)}).strict();
export const mediaAssetUpdateSchema=z.object({expectedRevision:z.number().int().positive(),title:nameSchema.max(120),description:z.string().max(500)}).strict();
export const mediaAssetReplaceSchema=mediaAssetUpdateSchema.extend({imageBase64:z.string().min(4).max(14_000_000).regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/)}).strict();
export const mediaAssetDeleteSchema=mediaAssetUpdateSchema.pick({expectedRevision:true}).strict();
export const mediaBackgroundUpdateSchema=z.object({expectedRevision:z.number().int().positive(),assetId:uuidSchema.nullable()}).strict();
export type MediaAlbumCreate=z.infer<typeof mediaAlbumCreateSchema>;
export type MediaAlbumUpdate=z.infer<typeof mediaAlbumUpdateSchema>;
export type MediaAlbumGrant=z.infer<typeof mediaAlbumGrantSchema>;
export type MediaDisplayGrant=z.infer<typeof mediaDisplayGrantSchema>;
export type MediaAssetUpload=z.infer<typeof mediaAssetUploadSchema>;
export type MediaAssetUpdate=z.infer<typeof mediaAssetUpdateSchema>;
export type MediaAssetReplace=z.infer<typeof mediaAssetReplaceSchema>;
export type MediaAssetDelete=z.infer<typeof mediaAssetDeleteSchema>;
export type MediaBackgroundUpdate=z.infer<typeof mediaBackgroundUpdateSchema>;
export const renderAckSchema = z.object({ cardId: uuidSchema, revision: z.number().int().positive(), renderedAt: isoInstant }).strict();

export const installationPublicContactUpdateSchema = z.object({
  expectedRevision: z.number().int().nonnegative(),
  operatorName: z.string().trim().min(2).max(160),
  postalAddress: z.string().trim().min(5).max(500),
  contactEmail: z.string().trim().email().max(254)
}).strict();
export type InstallationPublicContactUpdate = z.infer<typeof installationPublicContactUpdateSchema>;

export const integrationItemKinds = ['reminder', 'alert', 'event', 'summary', 'list', 'observation'] as const;
export const integrationItemPriorities = ['low', 'normal', 'high', 'urgent'] as const;
export const integrationCapabilities = ['integration.items.write', 'integration.items.delete', 'integration.items.read', 'ha.groceries.read', 'ha.groceries.write', 'ha.messages.read', 'ha.messages.write', 'ha.calendar.read', 'ha.calendar.write'] as const;
export const integrationUncertaintyLevels = ['low', 'medium', 'high', 'unknown'] as const;
export const integrationItemCategories = ['school', 'childcare', 'activity', 'meal', 'travel', 'weather', 'home', 'other'] as const;

export const integrationCapabilitySchema = z.enum(integrationCapabilities);
const safeHttpUrlSchema = z.string().url().max(2048).refine((value) => {
  try {
    const url = new URL(value);
    const credentialQueryKeys=new Set([
      'token','accesstoken','refreshtoken','idtoken','apikey','key','auth','authorization','bearer','jwt','credential',
      'password','secret','clientsecret','signature','sharedaccesssignature','sastoken','sig','session','cookie','securitytoken',
      'sr','st','spr'
    ]);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.hash
      && [...url.searchParams.keys()].every((key)=>{
        const compact=key.normalize('NFKC').toLowerCase().replace(/[^a-z0-9]/g,'');
        return !credentialQueryKeys.has(compact)&&!/^(?:xamz|xgoog)(?:signature|credential|securitytoken)$/.test(compact);
      });
  } catch { return false; }
}, 'safe_http_url_required');
const integrationExternalIdSchema = z.string().trim().min(1).max(160)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/, 'external_id_invalid');
const integrationTargetsSchema = z.object({
  household: z.boolean().default(false),
  personIds: z.array(uuidSchema).max(50).default([]),
  displayIds: z.array(uuidSchema).max(50).default([])
}).strict().refine((value) => value.household || value.personIds.length > 0 || value.displayIds.length > 0, 'targets_required')
  .refine((value) => new Set(value.personIds).size === value.personIds.length, 'duplicate_person_target')
  .refine((value) => new Set(value.displayIds).size === value.displayIds.length, 'duplicate_display_target');
const integrationSourceSchema = z.object({
  label: z.string().trim().min(1).max(120),
  url: safeHttpUrlSchema.optional(),
  links: z.array(z.object({
    label: z.string().trim().min(1).max(120),
    url: safeHttpUrlSchema
  }).strict()).max(8).default([]),
  observedAt: isoInstant,
  generatedAt: isoInstant.optional(),
  uncertainty: z.enum(integrationUncertaintyLevels)
}).strict().refine((value) => new TextEncoder().encode(JSON.stringify(value)).byteLength <= 3500, 'source_too_large');
const integrationMetadataSchema = z.object({
  category: z.enum(integrationItemCategories).optional(),
  icon: z.string().regex(/^[a-z0-9-]{1,40}$/).optional(),
  location: z.string().trim().min(1).max(160).optional(),
  allDay: z.boolean().optional(),
  actionUrl: safeHttpUrlSchema.optional()
}).strict().refine((value) => new TextEncoder().encode(JSON.stringify(value)).byteLength <= 3500, 'metadata_too_large');
const integrationEntrySchema = z.object({
  label: z.string().trim().min(1).max(200),
  detail: z.string().trim().min(1).max(500).optional()
}).strict();

export const integrationItemUpsertSchema = z.object({
  externalId: integrationExternalIdSchema,
  expectedRevision: z.number().int().nonnegative(),
  kind: z.enum(integrationItemKinds),
  contentLocale: localeSchema,
  targets: integrationTargetsSchema,
  title: z.string().trim().min(1).max(160),
  body: z.string().trim().min(1).max(4000),
  entries: z.array(integrationEntrySchema).max(40).default([]),
  priority: z.enum(integrationItemPriorities).default('normal'),
  publishAt: isoInstant.nullable().default(null),
  startsAt: isoInstant.nullable().default(null),
  endsAt: isoInstant.nullable().default(null),
  expiresAt: isoInstant.nullable().default(null),
  source: integrationSourceSchema,
  metadata: integrationMetadataSchema.default({})
}).strict().superRefine((value, context) => {
  if (value.kind === 'list' && value.entries.length === 0) context.addIssue({ code: 'custom', path: ['entries'], message: 'list_entries_required' });
  if (value.kind !== 'list' && value.entries.length > 0) context.addIssue({ code: 'custom', path: ['entries'], message: 'entries_only_supported_for_list' });
  if (value.kind === 'event' && !value.startsAt) context.addIssue({ code: 'custom', path: ['startsAt'], message: 'event_start_required' });
  if (value.source.generatedAt && new Date(value.source.generatedAt) < new Date(value.source.observedAt)) context.addIssue({ code: 'custom', path: ['source', 'generatedAt'], message: 'generated_before_observed' });
  if (value.startsAt && value.endsAt && new Date(value.endsAt) < new Date(value.startsAt)) context.addIssue({ code: 'custom', path: ['endsAt'], message: 'ends_before_start' });
  if (value.publishAt && value.expiresAt && new Date(value.expiresAt) <= new Date(value.publishAt)) context.addIssue({ code: 'custom', path: ['expiresAt'], message: 'expires_before_publish' });
  if (value.startsAt && value.expiresAt && new Date(value.expiresAt) <= new Date(value.startsAt)) context.addIssue({ code: 'custom', path: ['expiresAt'], message: 'expires_before_start' });
});

export const integrationItemWithdrawSchema = z.object({ expectedRevision: z.number().int().positive() }).strict();
export const integrationConnectionCreateSchema = z.object({
  name: nameSchema,
  displayIds: z.array(uuidSchema).max(50).default([]),
  credential: z.object({
    name: nameSchema,
    capabilities: z.array(integrationCapabilitySchema).min(1).max(integrationCapabilities.length)
      .refine((value) => new Set(value).size === value.length, 'duplicate_capability'),
    expiresAt: isoInstant.nullable().default(null)
  }).strict().optional()
}).strict();
export const integrationConnectionUpdateSchema = z.object({
  name: nameSchema.optional(),
  displayIds: z.array(uuidSchema).max(50).optional(),
  expectedRevision: z.number().int().positive()
}).strict().refine((value) => value.name !== undefined || value.displayIds !== undefined, 'update_required');
export const integrationConnectionRevisionSchema = z.object({ expectedRevision: z.number().int().positive() }).strict();
export const integrationCredentialCreateSchema = z.object({
  name: nameSchema,
  capabilities: z.array(integrationCapabilitySchema).min(1).max(integrationCapabilities.length)
    .refine((value) => new Set(value).size === value.length, 'duplicate_capability'),
  expiresAt: isoInstant.nullable().default(null),
  expectedRevision: z.number().int().positive()
}).strict();
export const integrationCredentialRevokeSchema = z.object({ expectedRevision: z.number().int().positive() }).strict();

export const calendarProviders = ['google','microsoft','ics','home_assistant'] as const;
export const calendarBridgeKinds = ['direct','spond_calendar','spond_home_assistant'] as const;
const calendarSecretUrlSchema=z.string().url().max(4096).transform((value)=>new URL(value.replace(/^webcal:/i,'https:')).toString()).refine((value)=>{try{const url=new URL(value);return url.protocol==='https:'&&!url.username&&!url.password&&!url.hash;}catch{return false;}},'https_calendar_url_required');
export const calendarConnectionCreateSchema=z.object({
  provider:z.enum(calendarProviders),
  name:nameSchema,
  bridgeKind:z.enum(calendarBridgeKinds).default('direct'),
  icsUrl:calendarSecretUrlSchema.optional(),
  syncIntervalMinutes:z.union([z.literal(5),z.literal(15),z.literal(30)]).optional(),
  replacesConnectionId:uuidSchema.optional()
}).strict().superRefine((value,ctx)=>{
  if(value.provider==='ics'&&!value.icsUrl)ctx.addIssue({code:'custom',path:['icsUrl'],message:'ics_url_required'});
  if(value.provider!=='ics'&&value.icsUrl)ctx.addIssue({code:'custom',path:['icsUrl'],message:'ics_url_not_allowed'});
  if(value.bridgeKind==='spond_calendar'&&value.provider==='ics')ctx.addIssue({code:'custom',path:['provider'],message:'spond_bridge_requires_google_or_microsoft'});
  if(value.provider==='home_assistant'&&!['direct','spond_home_assistant'].includes(value.bridgeKind))ctx.addIssue({code:'custom',path:['bridgeKind'],message:'home_assistant_bridge_invalid'});
  if(value.provider!=='home_assistant'&&value.bridgeKind==='spond_home_assistant')ctx.addIssue({code:'custom',path:['provider'],message:'spond_home_assistant_requires_home_assistant'});
  if(value.replacesConnectionId&&value.provider!=='microsoft')ctx.addIssue({code:'custom',path:['replacesConnectionId'],message:'replacement_requires_microsoft'});
  if(value.provider!=='ics'&&value.syncIntervalMinutes!==undefined)ctx.addIssue({code:'custom',path:['syncIntervalMinutes'],message:'sync_interval_requires_ics'});
});
export const calendarIcsUrlUpdateSchema=z.object({expectedRevision:z.number().int().positive(),icsUrl:calendarSecretUrlSchema}).strict();
export const calendarSourceUpdateSchema=z.object({
  expectedRevision:z.number().int().positive(),
  enabled:z.boolean(),
  bridgeKind:z.enum(calendarBridgeKinds).default('direct'),
  purpose:z.enum(['calendar','waste']).default('calendar'),
  displayName:z.string().trim().min(1).max(80).nullable().optional(),
  syncWindowDays:z.object({past:z.number().int().min(0).max(31),future:z.number().int().min(1).max(366)}).strict().optional(),
  appliesTo:z.object({household:z.boolean().default(false),personIds:z.array(uuidSchema).max(50).default([])}).strict()
    .refine((value)=>value.household||value.personIds.length>0,'calendar_subject_required')
    .refine((value)=>new Set(value.personIds).size===value.personIds.length,'duplicate_person_subject'),
  visibility:z.object({
    household:z.boolean().default(false),
    personIds:z.array(uuidSchema).max(50).default([]).refine((value)=>new Set(value).size===value.length,'duplicate_person_reader'),
    displayIds:z.array(uuidSchema).max(50).default([]).refine((value)=>new Set(value).size===value.length,'duplicate_display_target')
  }).strict().refine((value)=>value.household||value.personIds.length>0||value.displayIds.length>0,'calendar_reader_required')
}).strict().superRefine((value,ctx)=>{
  if(value.purpose==='waste'&&(!value.appliesTo.household||value.appliesTo.personIds.length))ctx.addIssue({code:'custom',path:['appliesTo'],message:'waste_requires_household_subject'});
});
export const calendarSourceRefreshSchema=z.object({expectedRevision:z.number().int().positive()}).strict();
export const temperatureSensorDiscoverySchema=z.object({expectedRevision:z.number().int().positive(),search:z.string().trim().max(100).default(''),cursor:z.number().int().min(0).default(0)}).strict();
export const temperatureSensorSelectSchema=z.object({expectedRevision:z.number().int().positive(),externalId:z.string().min(1).max(500)}).strict();
export const temperatureSensorUpdateSchema=z.object({
  expectedRevision:z.number().int().positive(),enabled:z.boolean(),
  displayName:z.string().trim().min(1).max(80),order:z.number().int().min(0).max(1000),
  visibility:z.object({
    household:z.boolean().default(false),
    personIds:z.array(uuidSchema).max(50).default([]).refine((value)=>new Set(value).size===value.length,'duplicate_person_reader'),
    displayIds:z.array(uuidSchema).max(50).default([]).refine((value)=>new Set(value).size===value.length,'duplicate_display_target')
  }).strict().refine((value)=>value.household||value.personIds.length>0||value.displayIds.length>0,'temperature_reader_required')
}).strict();
export const temperatureSensorRevisionSchema=z.object({expectedRevision:z.number().int().positive()}).strict();
export const homeAssistantControlActions=['light.turn_on','light.turn_off','cover.open_cover'] as const;
export const homeAssistantControlDiscoverySchema=z.object({expectedConnectionRevision:z.number().int().positive()}).strict();
export const homeAssistantControlSelectSchema=z.object({
  expectedConnectionRevision:z.number().int().positive(),registryId:z.string().trim().min(1).max(512),
  displayName:z.string().trim().min(1).max(80).nullable().optional()
}).strict();
export const homeAssistantControlGrantSchema=z.object({
  expectedRevision:z.number().int().positive(),
  personGrants:z.array(z.object({personId:uuidSchema,canRead:z.boolean(),actions:z.array(z.enum(homeAssistantControlActions)).max(3)}).strict()).max(50),
  displayGrants:z.array(z.object({displayId:uuidSchema,canRead:z.boolean(),actions:z.array(z.enum(homeAssistantControlActions)).max(3)}).strict()).max(50)
}).strict().refine((value)=>new Set(value.personGrants.map((row)=>row.personId)).size===value.personGrants.length,'duplicate_person_grant')
  .refine((value)=>new Set(value.displayGrants.map((row)=>row.displayId)).size===value.displayGrants.length,'duplicate_display_grant')
  .superRefine((value,ctx)=>{
    for(const [index,grant] of value.personGrants.entries()){if(!grant.canRead&&grant.actions.length)ctx.addIssue({code:'custom',path:['personGrants',index,'actions'],message:'control_action_requires_read'});if(!grant.canRead&&!grant.actions.length)ctx.addIssue({code:'custom',path:['personGrants',index],message:'omit_empty_control_grant'});}
    for(const [index,grant] of value.displayGrants.entries()){if(!grant.canRead&&grant.actions.length)ctx.addIssue({code:'custom',path:['displayGrants',index,'actions'],message:'control_action_requires_read'});if(!grant.canRead&&!grant.actions.length)ctx.addIssue({code:'custom',path:['displayGrants',index],message:'omit_empty_control_grant'});}
  });
export const homeAssistantControlRevisionSchema=z.object({expectedRevision:z.number().int().positive()}).strict();
export const homeAssistantControlDispatchSchema=z.object({
  expectedRevision:z.number().int().positive(),action:z.enum(homeAssistantControlActions),idempotencyKey:z.string().min(16).max(128),
  confirmationToken:z.string().min(32).max(256).optional()
}).strict().superRefine((value,ctx)=>{
  if(value.action!=='cover.open_cover'&&value.confirmationToken)ctx.addIssue({code:'custom',path:['confirmationToken'],message:'confirmation_not_allowed'});
});
export const calendarConnectionRevisionSchema=z.object({expectedRevision:z.number().int().positive()}).strict();
export const calendarSyncScheduleSchema=z.object({expectedRevision:z.number().int().positive(),syncIntervalMinutes:z.union([z.literal(5),z.literal(15),z.literal(30)])}).strict();
export const calendarOAuthStartSchema=z.object({access:z.enum(['read','write']).optional()}).strict();
export const calendarWriteAccessSchema=z.object({expectedRevision:z.number().int().positive(),enabled:z.boolean(),allowMembers:z.boolean().default(false)}).strict();
const calendarEventLocation=z.string().trim().max(500).nullable().default(null).transform((value)=>value||null);
const calendarCivilDate=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value)=>{const date=new Date(`${value}T00:00:00Z`);return !Number.isNaN(date.getTime())&&date.toISOString().startsWith(value);});
const calendarInstant=z.string().datetime({offset:true}).transform((value)=>new Date(value).toISOString());
/** All-day events use civil dates with an exclusive end date. Timed events use instants. */
export const calendarEventDraftSchema=z.discriminatedUnion('allDay',[
  z.object({allDay:z.literal(true),title:z.string().trim().min(1).max(255),start:calendarCivilDate,end:calendarCivilDate,location:calendarEventLocation}).strict(),
  z.object({allDay:z.literal(false),title:z.string().trim().min(1).max(255),start:calendarInstant,end:calendarInstant,location:calendarEventLocation}).strict()
]).superRefine((value,ctx)=>{
  const duration=Date.parse(value.end)-Date.parse(value.start);
  if(!(duration>0)||duration>366*86_400_000)ctx.addIssue({code:'custom',path:['end'],message:'calendar_event_end_invalid'});
});
const calendarEventVersion=z.string().min(3).max(600);
export const calendarEventCreateSchema=z.object({sourceId:uuidSchema,requestId:uuidSchema,event:calendarEventDraftSchema}).strict();
export const calendarEventUpdateSchema=z.object({etag:calendarEventVersion,event:calendarEventDraftSchema}).strict();
export const calendarEventDeleteSchema=z.object({etag:calendarEventVersion}).strict();
export const microsoftLinkStartSchema=z.object({currentPassword:z.string().min(1).max(128)}).strict();
export const microsoftLoginCompleteSchema=z.object({completionToken:z.string().min(32).max(256)}).strict();
export const calendarOAuthCompleteSchema=z.object({completionToken:z.string().min(32).max(256)}).strict();
export const calendarDeviceCodePollSchema=z.object({deviceFlowToken:z.string().min(32).max(256)}).strict();
export const calendarPreviewSchema=z.object({expectedSourceRevision:z.number().int().positive(),syncWindowDays:z.object({past:z.number().int().min(0).max(31),future:z.number().int().min(1).max(366)}).strict().optional()}).strict();
export const calendarConnectionDeleteSchema=z.object({expectedRevision:z.number().int().positive()}).strict();
export const calendarConnectionDeleteBatchSchema=z.object({connections:z.array(z.object({id:uuidSchema,expectedRevision:z.number().int().positive()}).strict()).min(1).max(12)}).strict().superRefine((value,ctx)=>{if(new Set(value.connections.map(row=>row.id)).size!==value.connections.length)ctx.addIssue({code:'custom',path:['connections'],message:'duplicate_calendar_connection'});});
export const calendarProviderConfigurationSchema=z.object({
  expectedRevision:z.number().int().nonnegative(),
  status:z.enum(['active','disabled']),
  clientId:z.string().trim().min(1).max(1000).optional(),
  clientSecret:z.string().trim().min(1).max(4000).optional(),
  clearClientSecret:z.boolean().optional(),
  tenant:z.string().trim().min(1).max(100).optional(),
  origin:z.string().url().max(2048).optional(),
  googleOAuthJson:z.unknown().optional()
}).strict();

export const aiOperations = ['generate', 'extract', 'classify', 'plan'] as const;
export const aiModelTiers = ['routine', 'strong'] as const;
export const aiReasoningEfforts = ['none', 'low', 'medium', 'high'] as const;
export const aiProviderIds = ['openai', 'chatgpt_subscription', 'openai_compatible', 'gemini', 'anthropic'] as const;
export const aiUncertaintyLevels = ['low', 'medium', 'high', 'unknown'] as const;

export const aiSourceEvidenceSchema = z.object({
  url: z.string().url().max(2048),
  observedAt: isoInstant,
  uncertainty: z.enum(aiUncertaintyLevels)
}).strict();

export const aiResponseSchemaSchema = z.object({
  name: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/),
  schema: z.record(z.string(), z.unknown()).refine((value) => {
    try { return JSON.stringify(value).length <= 8_000; } catch { return false; }
  })
}).strict();

/** Provider-neutral work: provider and concrete model are deliberately absent. */
export const aiTaskSchema = z.object({
  operation: z.enum(aiOperations),
  purpose: z.string().trim().min(1).max(128),
  input: z.string().min(1).max(32_000),
  modelTier: z.enum(aiModelTiers),
  maxOutputTokens: z.number().int().min(16).max(8192).optional(),
  responseSchema: aiResponseSchemaSchema.optional(),
  sources: z.array(aiSourceEvidenceSchema).max(20).default([])
}).strict();

export const aiUsageSchema = z.object({
  inputTokens: z.number().int().nonnegative().optional(),
  outputTokens: z.number().int().nonnegative().optional(),
  cachedInputTokens: z.number().int().nonnegative().optional(),
  cacheWriteTokens: z.number().int().nonnegative().optional(),
  reasoningTokens: z.number().int().nonnegative().optional()
}).strict();

export const aiResultSchema = z.object({
  output: z.string().min(1).max(32_000),
  generatedAt: isoInstant,
  uncertainty: z.enum(aiUncertaintyLevels),
  sources: z.array(aiSourceEvidenceSchema).max(20),
  actualModel: z.string().trim().min(1).max(100).optional(),
  actualServiceTier: z.string().trim().min(1).max(80).optional(),
  usage: aiUsageSchema.optional()
}).strict();

/** Provider-neutral function tools. Providers translate these to their wire format. */
export const aiToolDefinitionSchema = z.object({
  name: z.string().regex(/^[a-z][a-z0-9_.-]{0,63}$/),
  description: z.string().trim().min(1).max(500),
  inputSchema: z.record(z.string(), z.unknown())
}).strict();

export const aiToolCallSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  name: z.string().regex(/^[a-z][a-z0-9_.-]{0,63}$/),
  arguments: z.unknown()
}).strict();

export const aiToolResultSchema = z.object({
  callId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  name: z.string().regex(/^[a-z][a-z0-9_.-]{0,63}$/),
  output: z.string().min(1).max(64_000)
}).strict();

export const aiProviderTurnSchema = z.object({
  output: z.string().trim().min(1).max(32_000).optional(),
  toolCalls: z.array(aiToolCallSchema).max(8).default([]),
  generatedAt: isoInstant,
  actualModel: z.string().trim().min(1).max(100).optional(),
  actualServiceTier: z.string().trim().min(1).max(80).optional(),
  usage: aiUsageSchema.optional()
}).strict().refine((value) => Boolean(value.output) !== (value.toolCalls.length > 0), {
  message: 'exactly_one_of_output_or_tool_calls'
});

export const aiSettingsUpdateSchema = z.object({
  fallbackProvider:z.enum(['openai','anthropic','openai_compatible']).nullable().optional(),
  dailyDispatchLimit:z.number().int().min(1).max(1000000).nullable().optional(),
  enabled: z.boolean().optional(),
  provider: z.enum(aiProviderIds).optional(),
  apiKey: z.string().min(1).max(512).nullable().optional(),
  baseUrl: z.string().trim().max(2048).nullable().optional(),
  defaultModel: z.string().trim().max(100).optional(),
  strongModel: z.string().trim().max(100).optional(),
  defaultReasoningEffort: z.enum(aiReasoningEfforts).optional(),
  strongReasoningEffort: z.enum(aiReasoningEfforts).optional(),
  expectedRevision: z.number().int().nonnegative()
}).strict().refine((value) => Object.keys(value).some((key) => key !== 'expectedRevision'));

export const aiConnectionTestSchema = z.object({ modelTier: z.enum(aiModelTiers) }).strict();

export const aiChatGptCredentialRecordSchema = z.object({
  version: z.literal(1),
  label: nameSchema,
  email: emailSchema.optional(),
  issuer: z.literal('https://auth.openai.com'),
  subject: z.string().min(1).max(500),
  clientId: z.string().min(8).max(300).refine((value)=>value!=='dynamic_agent_client'),
  extAgentHostId: z.string().regex(/^urn:uuid:[0-9a-f-]{36}$/),
  idToken: z.string().min(20).max(16_000),
  accessToken: z.string().min(20).max(16_000),
  refreshToken: z.string().min(20).max(16_000),
  tokenType: z.literal('Bearer'),
  expiresAt: isoInstant,
  earliestRefreshAt: isoInstant.optional(),
  scopes: z.array(z.string().min(1).max(160)).max(30),
  savedAt: isoInstant
}).strict();
export const aiChatGptImportSchema = z.object({
  credential: aiChatGptCredentialRecordSchema,
  expectedRevision: z.number().int().nonnegative()
}).strict();
export const aiChatGptDisconnectSchema = z.object({ expectedRevision: z.number().int().positive() }).strict();
export const aiChatGptSelectSchema = z.object({ expectedRevision: z.number().int().nonnegative() }).strict();
export const aiUsageQuerySchema = z.object({ days: z.coerce.number().int().refine((value)=>value===7||value===30).default(30) }).strict();

export const monitorProviderPolicies = ['default', 'local', 'openai'] as const;
export const monitorToolNames = ['web.open', 'weather.forecast'] as const;
export const monitorExecutionKinds = ['interpretation', 'test', 'manual', 'smarter', 'scheduled'] as const;
export const monitorExecutionStatuses = ['queued', 'running', 'succeeded', 'failed', 'superseded'] as const;
export const monitorExecutionProgressStages = ['queued', 'preparing', 'fetching_source', 'fetching_weather', 'analyzing', 'validating', 'finalizing'] as const;
export const monitorStates = ['draft', 'active', 'paused'] as const;
export const monitorLifecycleStatuses = ['incomplete', 'setup_failed', 'ready_for_approval', 'active', 'paused', 'running'] as const;
export const monitorTaskActions = ['interpret', 'test', 'approve', 'edit', 'delete', 'run', 'pause', 'resume', 'smarter', 'quality', 'refresh'] as const;
export const monitorActionBlockReasons = ['setup_required', 'setup_failed', 'running', 'state_not_allowed', 'targets_invalid', 'permission_denied'] as const;
const monitorTargetsSchema = z.object({
  personIds: z.array(uuidSchema).max(50).default([]),
  displayIds: z.array(uuidSchema).max(50).default([])
}).strict().refine((value) => value.personIds.length > 0 || value.displayIds.length > 0, 'target_required');

export const monitorTaskCreateSchema = z.object({
  name: nameSchema.optional(),
  instruction: z.string().trim().min(10).max(2000),
  sourceUrl: z.string().trim().max(2048).optional(),
  checkIntervalMinutes: z.number().int().min(15).max(10080).default(1440),
  noticeDaysBefore: z.number().int().min(0).max(30).default(1),
  noticeLocalTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).default('18:00'),
  targets: monitorTargetsSchema,
  providerPolicy: z.enum(monitorProviderPolicies).default('default'),
  modelTier: z.enum(aiModelTiers).default('routine')
}).strict();

export const monitorTaskUpdateSchema = monitorTaskCreateSchema.partial().extend({
  expectedRevision: z.number().int().positive()
}).strict().refine((value) => Object.keys(value).some((key) => key !== 'expectedRevision'));

export const monitorTaskRevisionSchema = z.object({ expectedRevision: z.number().int().positive() }).strict();
export const monitorTaskSubjectsSchema = z.object({
  expectedSubjectsRevision: z.number().int().positive(),
  personIds: z.array(uuidSchema).max(50)
    .refine((value) => new Set(value).size === value.length, 'duplicate_person_subject')
}).strict();
export const monitorResultReviewSchema = z.object({
  disposition: z.enum(['saved','handled','dismissed']),
  expectedRevision: z.number().int().nonnegative()
}).strict();
export const monitorTaskQualitySchema = z.object({
  expectedRevision: z.number().int().positive(),
  quality: z.enum(['standard', 'smarter'])
}).strict();
export const monitorInterpretationSchema = z.object({
  version: z.literal(1),
  resultKind: z.enum(['events', 'answer']).default('events'),
  summary: z.string().trim().min(1).max(500),
  eventTypes: z.array(z.string().trim().min(1).max(80)).max(20),
  keywords: z.array(z.string().trim().min(1).max(80)).max(50),
  people: z.array(z.string().trim().min(1).max(80)).max(20),
  noticeDaysBefore: z.number().int().min(0).max(30),
  noticeLocalTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  checkIntervalMinutes: z.number().int().min(15).max(10080),
  conditionalNotification: z.boolean().default(false),
  schedule: z.object({
    kind: z.literal('daily'),
    localTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    timezone: z.literal('Europe/Oslo')
  }).strict().optional(),
  weatherCondition: z.object({
    operator: z.literal('or'),
    conditions: z.array(z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('rain') }).strict(),
      z.object({ kind: z.literal('max_wind_speed'), comparison: z.literal('gt'), thresholdMps: z.number().min(0).max(150) }).strict()
    ])).min(1).max(2)
  }).strict().optional(),
  tools: z.array(z.enum(monitorToolNames)).min(1).max(6).optional(),
  location: z.object({
    query: z.string().trim().min(1).max(200),
    canonicalName: z.string().trim().min(1).max(200).optional(),
    municipality: z.string().trim().min(1).max(120).optional(),
    region: z.string().trim().min(1).max(120).optional(),
    country: z.string().trim().min(1).max(120).optional()
  }).strict().optional(),
  /** Server-anchored execution scope. Removed from ordinary task DTOs. */
  weatherScope: z.object({
    location: z.string().trim().min(1).max(200),
    period: z.enum(['today','tomorrow','date']),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    timeWindow: z.enum(['all','night','morning','afternoon','evening']),
    dynamicDateFromEvidence: z.boolean().optional()
  }).strict().superRefine((value,ctx)=>{if(value.period==='date'&&!value.dynamicDateFromEvidence&&!value.date)ctx.addIssue({code:'custom',message:'date_required',path:['date']});}).optional()
}).strict();

const calendarDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
});

export const monitorEvidenceSourceSchema = z.object({
  quote: z.string().trim().min(1).max(1000),
  sourceUrl: z.string().url().max(2048),
  claims: z.array(z.string().trim().min(1).max(500)).min(1).max(20)
}).strict();

export const monitorEventEvidenceSchema = z.object({
  quote: z.string().trim().min(1).max(500),
  sourceUrl: z.string().url().max(2048),
  claims: z.array(z.string().trim().min(1).max(500)).min(1).max(20).optional(),
  /** Additional server-anchored sources for a composite event. */
  sources: z.array(monitorEvidenceSourceSchema).min(1).max(6).optional()
}).strict();

export const monitorExtractionSchema = z.object({
  version: z.literal(1),
  events: z.array(z.object({
    date: calendarDateSchema,
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable(),
    type: z.string().trim().min(1).max(80),
    description: z.string().trim().min(1).max(500),
    actions: z.array(z.string().trim().min(1).max(200)).max(20),
    who: z.array(z.string().trim().min(1).max(80)).max(20),
    evidence: monitorEventEvidenceSchema,
    confidence: z.number().min(0).max(1),
    uncertainty: z.string().trim().max(500).nullable()
  }).strict()).max(200)
}).strict();

export const monitorAnswerSchema = z.object({
  version: z.literal(1),
  answer: z.string().trim().min(1).max(4000),
  evidence: z.object({
    quote: z.string().trim().min(1).max(1000),
    sourceUrl: z.string().url().max(2048)
  }).strict(),
  confidence: z.number().min(0).max(1),
  uncertainty: z.string().trim().max(500).nullable()
}).strict();

/** Reserved for a future authenticated ChatGPT Tasks/MCP connection. No endpoint consumes it in M2.1. */
export const chatGptBridgeInputV1Schema = z.object({
  version: z.literal(1),
  taskId: uuidSchema,
  idempotencyKey: z.string().min(8).max(128),
  task: aiTaskSchema
}).strict();

export const chatGptBridgeResultV1Schema = z.object({
  version: z.literal(1),
  taskId: uuidSchema,
  idempotencyKey: z.string().min(8).max(128),
  result: aiResultSchema
}).strict();

export type AiOperation = (typeof aiOperations)[number];
export type AiModelTier = (typeof aiModelTiers)[number];
export type AiReasoningEffort = (typeof aiReasoningEfforts)[number];
export type AiProviderId = (typeof aiProviderIds)[number];
export type MonitorProviderPolicy = (typeof monitorProviderPolicies)[number];
export type MonitorToolName = (typeof monitorToolNames)[number];
export type MonitorExecutionKind = (typeof monitorExecutionKinds)[number];
export type MonitorExecutionStatus = (typeof monitorExecutionStatuses)[number];
export type MonitorExecutionProgressStage = (typeof monitorExecutionProgressStages)[number];
export type MonitorLifecycleStatus = (typeof monitorLifecycleStatuses)[number];
export type MonitorTaskAction = (typeof monitorTaskActions)[number];
export type MonitorActionBlockReason = (typeof monitorActionBlockReasons)[number];
export interface MonitorTaskLifecycle {
  status: MonitorLifecycleStatus;
  setupComplete: boolean;
  actions: Record<MonitorTaskAction, { enabled: boolean; reason: MonitorActionBlockReason | null }>;
}
export type AiTask = z.infer<typeof aiTaskSchema>;
export type AiResult = z.infer<typeof aiResultSchema>;
export type AiToolDefinition = z.infer<typeof aiToolDefinitionSchema>;
export type AiToolCall = z.infer<typeof aiToolCallSchema>;
export type AiToolResult = z.infer<typeof aiToolResultSchema>;
export type AiProviderTurn = z.infer<typeof aiProviderTurnSchema>;

export type ErrorCode =
  | 'BAD_REQUEST' | 'VALIDATION_FAILED' | 'UNAUTHENTICATED' | 'CSRF_REQUIRED' | 'FORBIDDEN'
  | 'NOT_FOUND' | 'CONFLICT' | 'REVISION_CONFLICT' | 'RATE_LIMITED' | 'INSTALLATION_CLAIMED'
  | 'CLAIM_EXPIRED' | 'INVITATION_INVALID' | 'INVITATION_EXPIRED' | 'PAIRING_EXPIRED' | 'PAIRING_INVALID' | 'SCHEDULE_INVALID'
  | 'AI_CONFIGURATION_INVALID' | 'AI_DISABLED' | 'AI_PROVIDER_UNAVAILABLE' | 'AI_UPSTREAM_ERROR'
  | 'AI_RESPONSE_INVALID' | 'AI_TIMEOUT' | 'AI_ENDPOINT_BLOCKED'
  | 'AI_REAUTHORIZATION_REQUIRED' | 'AI_PLAN_PERMISSION_REQUIRED' | 'AI_PLAN_USAGE_LIMITED' | 'AI_PLAN_NOT_ELIGIBLE' | 'AI_STREAM_INTERRUPTED'
  | 'AI_KEY_INVALID' | 'AI_PERMISSION_DENIED' | 'AI_BILLING_REQUIRED' | 'AI_PROVIDER_RATE_LIMITED' | 'AI_MODEL_UNAVAILABLE'
  | 'MONITOR_SOURCE_UNAVAILABLE' | 'MONITOR_SOURCE_TIMEOUT' | 'MONITOR_SOURCE_TOO_LARGE'
  | 'MONITOR_SOURCE_UNSUPPORTED' | 'MONITOR_SOURCE_REQUIRED' | 'MONITOR_SOURCE_AMBIGUOUS'
  | 'CALENDAR_SOURCE_USE_ICS'
  | 'CALENDAR_ICS_ACCESS_DENIED' | 'CALENDAR_ICS_BUSY' | 'CALENDAR_ICS_GOOGLE_VIEW_URL'
  | 'CALENDAR_ICS_HTTP_ERROR' | 'CALENDAR_ICS_INVALID' | 'CALENDAR_ICS_NETWORK_ERROR'
  | 'CALENDAR_ICS_PARSE_FAILED' | 'CALENDAR_ICS_PARSE_LIMIT' | 'CALENDAR_ICS_PARSE_TIMEOUT'
  | 'CALENDAR_ICS_TIMEOUT' | 'CALENDAR_ICS_TOO_LARGE' | 'CALENDAR_ICS_UNSUPPORTED'
  | 'CALENDAR_ICS_URL_CHANGED'
  | 'MONITOR_INTERPRETATION_INVALID' | 'MONITOR_INTERPRETATION_SCHEMA_INVALID'
  | 'MONITOR_INTERPRETATION_SOURCE_REFUSAL' | 'MONITOR_OWNER_UNAUTHORIZED' | 'MONITOR_RUNNING'
  | 'MONITOR_WORKER_INTERRUPTED'
  | 'MONITOR_SETUP_REQUIRED' | 'MONITOR_TARGET_INVALID'
  | 'MONITOR_TOOL_INVALID' | 'MONITOR_TOOL_LIMIT'
  | 'MONITOR_LOCATION_REQUIRED' | 'MONITOR_LOCATION_AMBIGUOUS' | 'MONITOR_LOCATION_NOT_FOUND'
  | 'MONITOR_WEATHER_UNAVAILABLE' | 'MONITOR_WEATHER_RATE_LIMITED' | 'MONITOR_WEATHER_INVALID' | 'MONITOR_WEATHER_FORBIDDEN'
  | 'MONITOR_WEATHER_CONFIGURATION_INVALID' | 'MONITOR_WEATHER_DATE_UNAVAILABLE' | 'AI_COMPOSITION_INVALID' | 'INTERNAL_ERROR';

export interface ApiErrorBody { error: { code: ErrorCode; requestId: string; details?: Record<string, unknown> } }
