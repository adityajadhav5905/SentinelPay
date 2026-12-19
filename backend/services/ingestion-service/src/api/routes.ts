import express from 'express';
import { ingestTransaction, getReference } from './controllers';
import { requireBankChannel } from '../middleware/auth.middleware';

const router = express.Router();

/**
 * @swagger
 * components:
 *   securitySchemes:
 *     bankChannelKey:
 *       type: apiKey
 *       in: header
 *       name: x-api-key
 *   schemas:
 *     TransactionInput:
 *       type: object
 *       required: [txId, customerId, merchantId, amount, channel, deviceId]
 *       properties:
 *         txId: { type: string, example: "tx_9f2c1a" }
 *         customerId: { type: string, example: "C0042" }
 *         merchantId: { type: integer, example: 30 }
 *         amount: { type: number, example: 143.44 }
 *         currency: { type: string, enum: [USD, EUR, GBP, INR], example: "USD" }
 *         channel: { type: string, enum: [POS, Mobile, Web], example: "POS" }
 *         deviceId: { type: string, example: "dev_81" }
 *         timestamp: { type: string, format: date-time, description: "Defaults to now" }
 *         sim:
 *           type: object
 *           description: Simulator ground truth (evaluation only)
 *           properties:
 *             scenario: { type: string, example: "NORMAL" }
 *             isFraud: { type: boolean, example: false }
 */

/**
 * @swagger
 * /v1/transactions:
 *   post:
 *     summary: Ingest one payment from the bank channel
 *     description: Derives the dataset features (distance, hour, velocity, new device, ...), stores the transaction and publishes it to Kafka.
 *     tags: [Transactions]
 *     security:
 *       - bankChannelKey: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/TransactionInput'
 *     responses:
 *       202: { description: Accepted }
 *       400: { description: Validation error }
 *       401: { description: Missing or invalid x-api-key }
 *       409: { description: Duplicate txId }
 *       422: { description: Unknown customer or merchant }
 */
router.post('/transactions', requireBankChannel, ingestTransaction);

/**
 * @swagger
 * /v1/reference:
 *   get:
 *     summary: Bank customers and merchants (used by the simulator)
 *     tags: [Reference]
 *     security:
 *       - bankChannelKey: []
 *     responses:
 *       200: { description: "{ customers: [...], merchants: [...] }" }
 *       401: { description: Missing or invalid x-api-key }
 */
router.get('/reference', requireBankChannel, getReference);

export default router;
