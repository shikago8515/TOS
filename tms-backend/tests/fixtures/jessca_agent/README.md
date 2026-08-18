# Jessca Agent 合成评估样本

此目录只记录 Jessca Agent PoC 的合成样本约定，不保存真实业务文件。

`scripts/engineering/evaluate-jessca-agent.mjs` 在系统临时目录调用仓库 Python
运行时生成以下文件，并在评估完成后删除：

- `synthetic-invoice.xlsx`：仅有 `PO`、`ARTICLE`、`PRICE` 表头及一行合成值；
- `synthetic-reference.xlsx`：同样为合成工作簿；
- `synthetic-tc-invoice.pdf`：最小 PDF 占位文件，用于确认 fixture 生成边界。

完整输入场景上传前两个工作簿；缺少参考表场景只上传发票工作簿。评估器从不调用
`/confirm`，不会执行 Jessca 处理逻辑。请勿向此目录添加客户文件、导出的结果或本机路径。
