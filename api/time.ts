export default {
  fetch(): Response {
    return Response.json(
      { nowMs: Date.now() },
      {
        headers: {
          'Cache-Control': 'no-store, no-cache, must-revalidate',
          'Access-Control-Allow-Origin': '*',
        },
      },
    );
  },
};
