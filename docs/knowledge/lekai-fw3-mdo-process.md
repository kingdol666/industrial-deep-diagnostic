# 乐凯 FW3 线 MDO 纵拉段工艺与参数知识（知识库版本，2026-12-27）

来源：`data/lekaiData/parameter_mapping.json`（XLSX 映射表 + `aligned_multidefect.csv` 数据核对）、`data/lekai-stability-job/ontology.json` 与 FW3 节点映射 API。语义已按 `parameter_mapping.json` 修正：W1C 为 MDO 纵拉辊/挤出机通道，F_PS 为熔体压力回路；单位与因果关系为推断，未在数据中直接确认。该文档随 `rag-retrieval-engine/config.yaml` 的 `index_sources` 被 RAG 知识库索引（scenario=multi）。

## 工艺顺序与设备
BOPET 双拉薄膜线工艺顺序：挤出/铸片（S1，主挤出机 MG、辅挤出机 SG、主/辅熔体过滤器）→ MDO 纵拉预热（S2，1–5# 辊，≈PET Tg 75°C）→ MDO 纵拉拉伸（S3，6–11# 辊，Tg+6~9°C≈82–84°C）→ MDO 急冷定型（S4，12–18# 辊，30–36°C）→ TDO 横拉 → 收卷。在线涂布如配置仅在 TDO 之后。

## 过程参数（44 路 SCADA 测点，30s 采样）
- `MD_TH001@PV` 至 `MD_TH018@PV`：1#–18# 纵拉辊温度（°C）。预热段 001–005 ≈75.3–76.5°C；拉伸段 006–011 ≈82.1–83.5°C；急冷定型段 012–018 ≈30.8–35.6°C。
- `W1C40@PV1`：1# 纵拉辊线速度（拉伸入口慢辊，典型均值 13.7 m/min，推断单位）；`W1C4B@PV1`：12# 纵拉辊线速度（拉伸出口快辊，典型均值 42.4 m/min）；MD 拉伸比 = W1C4B/W1C40 ≈3.08（CV≈1%）。
- `W1C7C@PV1` 至 `W1C8D@PV1`：18 个纵拉辊扭矩（W1C7C–7F 预热段 1–4#、W1C80 预热段 5#、W1C81–86 拉伸段 6–11#、W1C87–8D 急冷/冷却段 12–18#；其中 W1C83 为 8# 拉伸主段扭矩、W1C85 为 10# 拉伸末段扭矩、W1C8D 为 18# 冷却出口扭矩；单位 N·m 为推断，符号约定未声明）。
- `W1C00@PV1`：主挤出机螺杆转速 MG-SPEED（典型 24.6 rpm，推断）；`W1C01@PV1`：辅挤出机螺杆转速 SG-SPEED（典型 7.8 rpm，推断）。
- `F_PS002@PV1` / `F_PS003@PV1`：主过滤器前熔体压力 MF-P-BEFORE / 后压力 MF-P-AFTER（典型 13.8 / 7.1 MPa，推断）；`F_PS005@PV1` / `F_PS006@PV1`：辅过滤器前/后熔体压力 SF-P-BEFORE / SF-P-AFTER（典型 9.2 / 4.4 MPa，推断）。主过滤器压差 = F_PS002 − F_PS003 ≈6.8 MPa，可作过滤网堵塞间接指标。

## 质量与批次指标（批次级，aligned_multidefect.csv / 测试性能 API）
- `film_points` 膜内点类缺陷（CCD 点子统计，批次内累计）、`oligomer` 低聚物、`dust` 灰尘、`bubbles` 气泡、`melt_spots` 熔斑；`meters` 为批次长度；`product_model` 为产品牌号（如 FP21、FP41、PG22C、PG31DS、PG32B）；`batch_id` 为批次号；`start_time`/`end_time` 为批次起止时间（北京时间）。
- 单位未在映射表中声明时按“计数”转述，不臆造规格限；测试数据只作过程窗口的对照背景，不参与稳定性评分。

## 读数据纪律与典型共变线索
- 节点映射与数据列逐字 join：`virtual_id` 即过程/测试数据集列名；`meaning_confidence`/`unit_confidence` 标 HIGH/INFERRED 的语义必须保留置信标注。
- 统计共变不等于因果：主过滤器前/后压力（F_PS002↔F_PS003）可能同向同步波动，提示挤出供给侧共模而非过滤器本体劣化；温度-扭矩相关（如 MD_TH001↔W1C40/W1C4B、W1C89↔F_PS005）只作机理线索，需本次数据核验。
- 数据质量先查：MD_TH001 等通道可能存在零填充/死点嫌疑，MD_TH011 可能存在尖峰嫌疑；解读“稳定/异常”前先核查信号质量。
- 纯分析边界：只给咨询建议，不下发参数；缺少规格限时不得判定合格/不合格。
