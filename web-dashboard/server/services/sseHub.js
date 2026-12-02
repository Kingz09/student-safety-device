/**
 * In-memory Server-Sent Events (SSE) hub with role/parent-scoped broadcasting.
 */
class SseHub {
  constructor() {
    this.clients = new Set();
  }

  /**
   * Register a connected SSE client.
   * @param {object} client - { res, userId, role, allowedStudentIds: Set<number>|null }
   */
  addClient(client) {
    this.clients.add(client);
    const keepAlive = setInterval(() => {
      if (client.res.writableEnded) {
        clearInterval(keepAlive);
        this.clients.delete(client);
        return;
      }
      client.res.write(': ping\n\n');
    }, 25000);

    client.cleanup = () => {
      clearInterval(keepAlive);
      this.clients.delete(client);
    };
  }

  /**
   * Broadcast an event to eligible clients.
   * Parents only receive events for their linked studentIds.
   */
  broadcast(eventName, payload, studentId = null) {
    const serialized = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const client of this.clients) {
      if (client.res.writableEnded) {
        client.cleanup();
        continue;
      }
      if (client.role === 'parent') {
        if (!studentId || !client.allowedStudentIds || !client.allowedStudentIds.has(studentId)) {
          continue;
        }
      }
      client.res.write(serialized);
    }
  }

  closeAll() {
    for (const client of this.clients) {
      client.cleanup();
      if (!client.res.writableEnded) {
        client.res.end();
      }
    }
    this.clients.clear();
  }
}

module.exports = { SseHub };
