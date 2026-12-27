import { useEffect, useRef, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { analyticsApi } from '../api-integration/analytics';

/**
 * Subscribes to the analytics live stream.
 * Calls onEvent({ type, data }) for transaction.new, .scored, .decided, .investigated and .labeled.
 * Returns whether the stream is connected.
 */
export function useLiveEvents(onEvent) {
    const { token } = useAuth();
    const [connected, setConnected] = useState(false);
    const handler = useRef(onEvent);
    useEffect(() => {
        handler.current = onEvent;
    }, [onEvent]);

    useEffect(() => {
        if (!token) return undefined;
        const source = new EventSource(analyticsApi.eventsUrl(token));
        source.onopen = () => setConnected(true);
        source.onerror = () => setConnected(false); // EventSource reconnects by itself
        source.onmessage = (msg) => {
            try {
                const event = JSON.parse(msg.data);
                if (event.type && event.type !== 'connected') handler.current?.(event);
            } catch {
                // ignore malformed messages
            }
        };
        return () => source.close();
    }, [token]);

    return connected;
}
