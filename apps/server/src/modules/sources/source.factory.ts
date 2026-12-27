import greenhouseSource from "./greenhouse.source.js";
import leverSource from "./lever.source.js";
import ashbySource from "./ashby.source.js";
import workdaySource from "./workday.source.js";
import googleSource from "./google.source.js";
import webScraperSource from "./web-scraper.source.js";

class SourceFactory {
    all() {
        return [
            greenhouseSource,
            leverSource,
            ashbySource,
            workdaySource,
            googleSource,
            webScraperSource,
        ];
    }
}

export default new SourceFactory();
