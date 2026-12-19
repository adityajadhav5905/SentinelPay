import { prisma, Severity } from '@sentinelpay/database';

interface UserContext {
    userId: string;
    email: string | null;
    phone: string | null;
    settings: {
        emailEnabled: boolean;
        phoneEnabled: boolean;
        minSeverityForCall: Severity;
    };
}

/** Normalise a phone number to E.164 format (adds +91 for bare 10-digit Indian numbers). */
function normalisePhone(raw: string | null | undefined): string | null {
    if (!raw) return null;
    const digits = raw.replace(/\D/g, '');
    if (raw.startsWith('+')) return raw; // already E.164
    if (digits.length === 10) return `+91${digits}`; // Indian mobile
    if (digits.length === 12 && digits.startsWith('91')) return `+${digits}`;
    return raw; // return as-is for other formats
}

/**
 * Fetches a staff account's contact details and notification settings.
 */
export const getUserContext = async (userId: string): Promise<UserContext | null> => {
    try {
        const user = await prisma.user.findUnique({
            where: { id: userId },
            include: {
                notificationSettings: true,
            },
        });

        if (!user) return null;

        // Prefer notification_settings.phoneNumber, fall back to user.phone
        const rawPhone = user.notificationSettings?.phoneNumber || (user as any).phone || null;

        return {
            userId: user.id,
            email: user.email,
            phone: normalisePhone(rawPhone),
            settings: {
                emailEnabled: user.notificationSettings?.emailEnabled ?? true,
                phoneEnabled: user.notificationSettings?.phoneEnabled ?? !!(user as any).phone,
                minSeverityForCall: user.notificationSettings?.minSeverityForCall || 'CRITICAL',
            },
        };
    } catch (err) {
        console.error(`❌ DB Error fetching user context for ${userId}:`, err);
        return null;
    }
};

/**
 * Decides whether a channel should be used, based only on the account's settings
 * and the severity (no paid plans: every channel is available to the bank).
 */
export const canSendNotification = (
    context: UserContext,
    channel: 'EMAIL' | 'SMS' | 'VOICE',
    severity: Severity
): boolean => {
    const { settings } = context;

    if (channel === 'EMAIL') return settings.emailEnabled;

    if (channel === 'SMS') return settings.phoneEnabled;

    if (channel === 'VOICE') {
        // Voice calls only for HIGH/CRITICAL alerts
        return severity === 'CRITICAL' || severity === 'HIGH';
    }

    return false;
};
