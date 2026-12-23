export default {
  async fetch(request) {
    const url = new URL(request.url);

    if (url.pathname === "/health") {
      return Response.json({
        service: "blog-studio-api",
        status: "ok",
        phase: "phase-0",
        test: "health-check"
      });
    }

    return Response.json({
      service: "blog-studio-api",
      status: "running"
    });
  }
};
