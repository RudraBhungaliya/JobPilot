import sourceRegistry from "./source.registry.js";

class SourceBootstrap {
  initialize(): void {
    sourceRegistry.initialize();
  }
}

export default new SourceBootstrap();
