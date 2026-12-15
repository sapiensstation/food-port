'use client';
import { useEffect, useRef } from 'react';
import { io, Socket } from 'socket.io-client';
import { getToken } from '@/lib/api';

const KDS_WS_URL = (process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001').replace(/\/api$/, '');

export function useKdsSocket(
  vendorId: string | null,
  {
    onNewOrder,
    onOrderUpdate,
  }: {
    onNewOrder?: (order: unknown) => void;
    onOrderUpdate?: (update: unknown) => void;
  },
) {
  const socketRef = useRef<Socket | null>(null);

  // The handlers are held in a ref and read at call time. The effect depends only on
  // vendorId, so without this the socket would keep the first render's closures for the
  // life of the page and any handler reading later state would see stale values.
  const handlersRef = useRef({ onNewOrder, onOrderUpdate });
  useEffect(() => {
    handlersRef.current = { onNewOrder, onOrderUpdate };
  });

  useEffect(() => {
    if (!vendorId) return;

    const socket = io(`${KDS_WS_URL}/kds`, {
      // The server derives the room from this token and rejects a connection without
      // one; vendor_id in the query is no longer trusted and is not sent.
      auth: { token: getToken('vendor') ?? '' },
      transports: ['websocket'],
    });

    socketRef.current = socket;

    socket.on('new_order', (order: unknown) => handlersRef.current.onNewOrder?.(order));
    socket.on('order_update', (update: unknown) => handlersRef.current.onOrderUpdate?.(update));

    return () => {
      socket.disconnect();
      socketRef.current = null;
    };
  }, [vendorId]);

  return socketRef;
}
