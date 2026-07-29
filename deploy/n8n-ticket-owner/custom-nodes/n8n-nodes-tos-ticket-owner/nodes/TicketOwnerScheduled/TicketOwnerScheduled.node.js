"use strict";

const { runScheduledTicketJob } = require("./runner");


class TicketOwnerScheduled {
  constructor() {
    this.description = {
      displayName: "TOS Ticket ownership Playwright",
      name: "ticketOwnerScheduled",
      icon: "fa:ticket",
      group: ["transform"],
      version: 1,
      subtitle: "={{ $parameter.jobId }}",
      description: "在 n8n 执行中启动 Playwright，采集并归档 Ticket ownership",
      defaults: {
        name: "执行 Ticket Playwright",
      },
      inputs: ["main"],
      outputs: ["main"],
      properties: [
        {
          displayName: "Job ID",
          name: "jobId",
          type: "string",
          default: "",
          description: "留空时自动领取一条到期任务",
        },
      ],
    };
  }

  async execute() {
    const items = this.getInputData();
    const output = [];
    for (let index = 0; index < items.length; index += 1) {
      const jobId = String(this.getNodeParameter("jobId", index, "") || "").trim();
      const result = await runScheduledTicketJob({
        jobId,
        log: (message) => this.logger?.info?.(message),
      });
      output.push({
        json: result,
        pairedItem: { item: index },
      });
    }
    return [output];
  }
}


module.exports = {
  TicketOwnerScheduled,
};
