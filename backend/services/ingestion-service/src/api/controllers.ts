import { Request, Response } from 'express';
import { ZodError } from 'zod';
import { TransactionSchema } from './validators';
import {
    transactionService,
    UnknownReferenceError,
    DuplicateTransactionError,
} from '../services/transaction.service';
import { referenceService } from '../services/reference.service';

export const ingestTransaction = async (req: Request, res: Response) => {
    try {
        const input = TransactionSchema.parse(req.body);
        const tx = await transactionService.processTransaction(input);

        return res.status(202).json({
            status: 'accepted',
            id: tx.id,
            txId: tx.txId,
            features: {
                hour: tx.hour,
                geoDistance: tx.geoDistance,
                isLocal: tx.isLocal,
                isNewDevice: tx.isNewDevice,
                txCount1h: tx.txCount1h,
                amount24h: tx.amount24h,
                amountToAvgRatio: tx.amountToAvgRatio,
            },
        });
    } catch (error: any) {
        if (error instanceof ZodError) {
            return res.status(400).json({ error: 'Validation Error', details: error.errors });
        }
        if (error instanceof UnknownReferenceError) {
            return res.status(422).json({ error: error.message });
        }
        if (error instanceof DuplicateTransactionError) {
            return res.status(409).json({ error: error.message });
        }
        console.error('Error handling transaction:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const getReference = async (_req: Request, res: Response) => {
    try {
        res.json(await referenceService.all());
    } catch (error) {
        console.error('Error loading reference data:', error);
        res.status(500).json({ error: 'Internal Server Error' });
    }
};
