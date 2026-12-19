import { Request, Response } from 'express';
import { prisma } from '@sentinelpay/database';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { z } from 'zod';

const createStaffSchema = z.object({
    email: z.string().email(),
    name: z.string().min(2).max(100),
    password: z.string().min(8, 'Password must be at least 8 characters'),
    role: z.enum(['ANALYST', 'ADMIN']).default('ANALYST'),
});

/**
 * Bank staff accounts are created by an admin (there is no public sign-up).
 */
// Never send password hashes or OTPs back to the browser.
const withoutSecrets = <T extends { password?: unknown; otp?: unknown }>(user: T) => {
    const { password: _pw, otp: _otp, ...safe } = user;
    return safe;
};

export const createStaffUser = async (req: Request, res: Response) => {
    try {
        const { email, name, password, role } = createStaffSchema.parse(req.body);

        const existing = await prisma.user.findUnique({ where: { email } });
        if (existing) return res.status(409).json({ error: 'A staff account with this email already exists' });

        const user = await prisma.user.create({
            data: {
                id: `user_${crypto.randomUUID()}`,
                email,
                name,
                password: await bcrypt.hash(password, 10),
                role,
                isVerified: true,
                accountStatus: 'ACTIVE',
                notificationSettings: { create: { emailEnabled: true, phoneEnabled: false } },
            },
        });

        await prisma.auditLog.create({
            data: {
                userId: (req as any).user?.userId,
                action: 'STAFF_CREATED',
                details: { createdUserId: user.id, email, role },
            },
        });

        res.status(201).json({ message: 'Staff account created', user: withoutSecrets(user) });
    } catch (error) {
        if (error instanceof z.ZodError) {
            return res.status(400).json({ error: error.errors.map(e => e.message).join(', ') });
        }
        console.error('Create Staff Error:', error);
        res.status(500).json({ error: 'Failed to create staff account' });
    }
};

export const listUsers = async (req: Request, res: Response) => {
    try {
        const page = parseInt(req.query.page as string) || 1;
        const limit = parseInt(req.query.limit as string) || 10;
        const search = req.query.search as string;

        const where: any = {};
        if (search) {
            where.OR = [
                { email: { contains: search, mode: 'insensitive' } },
                { name: { contains: search, mode: 'insensitive' } }
            ];
        }

        const [users, total] = await Promise.all([
            prisma.user.findMany({
                where,
                skip: (page - 1) * limit,
                take: limit,
                orderBy: { createdAt: 'desc' },
            }),
            prisma.user.count({ where })
        ]);

        res.json({
            // never send password hashes to the console
            data: users.map(({ password, ...rest }) => rest),
            meta: {
                total,
                page,
                limit,
                totalPages: Math.ceil(total / limit)
            }
        });
    } catch (error) {
        console.error('List Users Error:', error);
        res.status(500).json({ error: 'Failed to list users' });
    }
};

export const updateUserRole = async (req: Request, res: Response) => {
    try {
        const { id } = req.params;
        const { role } = req.body;

        if (!['ANALYST', 'ADMIN'].includes(role)) {
            return res.status(400).json({ error: 'Invalid role' });
        }

        const user = await prisma.user.update({
            where: { id },
            data: { role }
        });

        res.json({ message: 'User role updated', user: withoutSecrets(user) });
    } catch (error) {
        console.error('Update Role Error:', error);
        res.status(500).json({ error: 'Failed to update role' });
    }
};

export const updateUserStatus = async (req: Request, res: Response) => {
    try {
        const { id } = req.params;
        const { status } = req.body;

        if (!['ACTIVE', 'SUSPENDED', 'BANNED'].includes(status)) {
            return res.status(400).json({ error: 'Invalid status. Must be ACTIVE, SUSPENDED, or BANNED.' });
        }

        const user = await prisma.user.update({
            where: { id },
            data: { accountStatus: status }
        });

        res.json({ message: `User account status updated to ${status}`, user: withoutSecrets(user) });
    } catch (error) {
        console.error('Update Status Error:', error);
        res.status(500).json({ error: 'Failed to update user status' });
    }
};

export const forcePasswordReset = async (req: Request, res: Response) => {
    try {
        const { id } = req.params;
        const { forceReset } = req.body; // boolean

        if (typeof forceReset !== 'boolean') {
            return res.status(400).json({ error: 'forceReset must be a boolean' });
        }

        // Check if user is an OAuth user
        const existingUser = await prisma.user.findUnique({ where: { id } });
        if (!existingUser) {
            return res.status(404).json({ error: 'User not found' });
        }

        if (forceReset && !existingUser.password && existingUser.googleId) {
            return res.status(400).json({ error: 'Cannot force password reset for Google OAuth users' });
        }

        const user = await prisma.user.update({
            where: { id },
            data: { forcePasswordReset: forceReset }
        });

        res.json({ message: `User forced password reset set to ${forceReset}`, user: withoutSecrets(user) });
    } catch (error) {
        console.error('Force Reset Error:', error);
        res.status(500).json({ error: 'Failed to update force password reset flag' });
    }
};
