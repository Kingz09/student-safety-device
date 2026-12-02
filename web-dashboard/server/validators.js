const { z } = require('zod');

const E164_REGEX = /^\+[1-9]\d{6,14}$/;
const DEVICE_ID_REGEX = /^[A-Za-z0-9_-]{2,64}$/;

const isoUtcSchema = z
  .string()
  .refine((val) => !Number.isNaN(Date.parse(val)), {
    message: 'Must be a valid ISO-8601 UTC timestamp',
  })
  .transform((val) => new Date(val).toISOString());

const latitudeSchema = z.number().finite().min(-90).max(90);
const longitudeSchema = z.number().finite().min(-180).max(180);

const heartbeatSchema = z.object({
  batteryLevel: z.number().int().min(0).max(100),
  signalStrengthCsq: z
    .number()
    .int()
    .refine((v) => (v >= 0 && v <= 31) || v === 99, {
      message: 'CSQ must be 0-31 or 99 (unknown)',
    }),
  gpsFix: z.boolean(),
  firmwareVersion: z.string().trim().min(1).max(64),
  latitude: latitudeSchema.optional(),
  longitude: longitudeSchema.optional(),
  recordedAt: isoUtcSchema.optional(),
});

const deliveryResultSchema = z.object({
  contactId: z.number().int().positive().optional(),
  contactName: z.string().trim().max(100).optional(),
  phone: z.string().trim().min(4).max(32).optional(),
  phoneMasked: z.string().trim().min(3).max(32).optional(),
  status: z.enum(['sent', 'failed', 'retrying']),
  retryCount: z.number().int().min(0).max(50).default(0),
});

const triggerAlertSchema = z.object({
  clientAlertId: z.string().trim().min(1).max(64).optional(),
  triggerTime: isoUtcSchema,
  latitude: latitudeSchema,
  longitude: longitudeSchema,
  gpsFix: z.boolean(),
  deliveryResults: z.array(deliveryResultSchema).max(10).default([]),
});

const cancelAlertSchema = z.object({
  cancelledAt: isoUtcSchema.optional(),
  reason: z.string().trim().max(250).optional(),
});

const loginSchema = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().min(1).max(256),
});

const createUserSchema = z.object({
  email: z.string().trim().email().max(254),
  name: z.string().trim().min(1).max(120),
  role: z.enum(['admin', 'security', 'parent']),
  password: z.string().min(8).max(256),
  studentIds: z.array(z.number().int().positive()).optional(),
});

const updateUserSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  role: z.enum(['admin', 'security', 'parent']).optional(),
  isActive: z.boolean().optional(),
  password: z.string().min(8).max(256).optional(),
  studentIds: z.array(z.number().int().positive()).optional(),
});

const createStudentSchema = z.object({
  fullName: z.string().trim().min(1).max(120),
  studentCode: z.string().trim().min(2).max(40),
  grade: z.string().trim().max(40).default(''),
  notes: z.string().trim().max(500).default(''),
  deviceId: z.string().trim().regex(DEVICE_ID_REGEX).nullable().optional(),
  parentUserIds: z.array(z.number().int().positive()).optional(),
});

const updateStudentSchema = createStudentSchema.partial();

const contactSchema = z.object({
  name: z.string().trim().min(1).max(120),
  relationship: z.string().trim().max(60).default(''),
  phoneE164: z
    .string()
    .trim()
    .regex(E164_REGEX, 'Phone number must be in international E.164 format (e.g. +15551234567)'),
  priority: z.number().int().min(1).max(10).default(1),
});

const createDeviceSchema = z.object({
  id: z.string().trim().regex(DEVICE_ID_REGEX, 'Device ID must be 2-64 alphanumeric, _ or - chars'),
  label: z.string().trim().max(120).default(''),
  studentId: z.number().int().positive().nullable().optional(),
  token: z.string().trim().min(12).max(128).optional(),
});

const updateDeviceSchema = z.object({
  label: z.string().trim().max(120).optional(),
  studentId: z.number().int().positive().nullable().optional(),
  rotateToken: z.boolean().optional(),
});

const updateAlertStatusSchema = z.object({
  status: z.enum(['ACKNOWLEDGED', 'RESOLVED', 'FALSE_ALARM']),
  note: z.string().trim().max(1000).optional(),
});

const addAlertNoteSchema = z.object({
  note: z.string().trim().min(1).max(1000),
});

const retentionSettingSchema = z.object({
  locationRetentionDays: z.number().int().min(1).max(3650),
});

module.exports = {
  E164_REGEX,
  DEVICE_ID_REGEX,
  heartbeatSchema,
  triggerAlertSchema,
  cancelAlertSchema,
  loginSchema,
  createUserSchema,
  updateUserSchema,
  createStudentSchema,
  updateStudentSchema,
  contactSchema,
  createDeviceSchema,
  updateDeviceSchema,
  updateAlertStatusSchema,
  addAlertNoteSchema,
  retentionSettingSchema,
};
