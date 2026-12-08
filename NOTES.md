# Implementation notes — giải thích cho nhóm

## 1. Vì sao có nhiều file ngoài index, script và style?

Ba file chính được tách đúng chức năng. `vendor` giữ D3 tại máy để không phụ thuộc
CDN. `data` giữ dữ liệu gốc, dữ liệu đã xử lý và metadata. Không xóa hai thư mục này.
File HTML standalone là bản đóng gói để mở nhanh; bản tách file là bản nên học/sửa.

## 2. Luồng hoạt động

1. `loadData()` đọc CSV bằng `d3.csv()` khi chạy HTTP, hoặc snapshot khi chạy offline.
2. `toNumber()` kiểm tra chuỗi rỗng trước khi đổi sang số; rỗng không trở thành 0.
3. `validateAnnualRows()` kiểm tra khóa năm, VNM, giá trị và công thức ngành.
4. `validateSnapshotMetadata()` đối chiếu tăng trưởng và số dòng chuẩn bị dữ liệu.
5. Dữ liệu hợp lệ được lưu riêng với `state` điều khiển giao diện.
6. `filteredRows()` lấy các năm trong khoảng; không sửa dữ liệu nguồn.
7. `renderAll()` vẽ view đang mở; `renderReadout()` cập nhật thông tin cùng một năm.
8. Các event gọi hàm thay đổi state rồi render lại phần liên quan.

## 3. Phân biệt state dễ nhầm

| State | Ý nghĩa |
|---|---|
| `year` | Năm được chọn lâu dài |
| `hoverYear` | Năm tạm thời dưới con trỏ |
| `pinned` | Khóa readout vào năm đã chọn; hover khác không ghi đè |
| `sector` | Ngành dùng cho biểu đồ chi tiết và scatterplot |
| `sectorLock` | Ngành được giữ nổi bật sau khi click legend |
| `hoverSector` | Ngành chỉ được nổi bật tạm thời khi hover/focus legend |
| `rangeHistory` | Lịch sử khoảng năm cho Undo range |
| `brushedYears` | Tập năm được chọn bằng scatter brush hoặc histogram |

`activeYear()` ưu tiên năm ghim, rồi năm hover, rồi năm chọn. Khi đổi khoảng năm,
năm chọn được kẹp vào khoảng mới để thông tin không trái với bộ lọc. `Escape`
bỏ ghim, bỏ focus legend và xóa nhóm năm được chọn.

## 4. Áp dụng từng lab

| Lab | Hàm / đoạn code chính | Điều cần giải thích được |
|---|---|---|
| 1 | HTML semantic; CSS tokens; `chartFrame`, DOM helpers | SVG có gốc tọa độ phía trên trái; CSS và JS có trách nhiệm riêng |
| 2 | `loadData`, `parseAnnualRow`, `renderGrowthBars`, `createGrowthBins` | Một dữ liệu năm tạo một growth bar; histogram đếm dữ liệu theo khoảng |
| 3 | `timeScale`, `numericDomain`, `drawTimeAxes`, `renderScatterplot` | Domain lấy từ dữ liệu; Y range đảo; `scaleSqrt` khiến diện tích bubble tỷ lệ GDP |
| 4 | `renderGrowthBars`, `renderEndpointBars`, `setRange` | Key là năm/ngành, không phải index; enter/update/exit; sort chỉ đổi thứ tự |
| 5 | `bindYearMarks`, `hoverYear`, `toggleYearPin`, tooltip helpers | D3 v7 nhận `(event, d)`; tách hover/pinned; brush không sửa dữ liệu nguồn |
| 6 | `renderComposition`, `renderLineChart`, `renderLegend` | `d3.group`, `d3.line`, `d3.stack`, `d3.area`; cùng năm trên nhiều chuỗi |

Ứng dụng chuyển kiến thức lab sang dữ liệu GDP; không đưa COVID/province dataset
không liên quan vào project chỉ để bắt chước bài lab. Lab 4 Add/Remove được áp dụng
bằng thay đổi tập năm hiển thị, keyed join và Undo range.

## 5. Hàm tính toán

`calculatePeriod()` trả về `change`, `cagr`, `elapsed`. Năm bắt đầu 1990 và kết thúc
2024 có 35 quan sát nhưng **34 năm đã trôi qua**. Không lấy 35 làm số mũ CAGR.

`sectorValue()` luôn sử dụng `gdp_current_usd`, dù người xem chuyển biểu đồ tổng
GDP sang constant 2015 US$. Residual trả về `null` vì giao diện không trình bày
nó như một ngành có giá trị tăng thêm độc lập.

`indexedValue()` cho phép so GDP tổng và GDP/người cùng mốc 100, tránh chồng hai
chuỗi có đơn vị khác nhau trên một trục. Hai line đều sử dụng chuỗi giá cố định.

`pearsonCorrelation()` chỉ là thống kê mô tả; với dưới 3 quan sát hoặc phương sai
bằng 0, trả N/A. Không vẽ đường hồi quy nhân quả, không suy ra đóng góp ngành.

## 6. Các quyết định về biểu đồ

- Stacked area giữ cả phần dư để tổng GDP vẫn là mẫu số gốc.
- Chuyển sang sector lines để so tỷ trọng chính xác hơn bằng vị trí theo trục Y.
- Trục bar và histogram có mốc 0; không dùng hai trục Y cho hai đơn vị khác nhau.
- Màu nông nghiệp/industry/services nhất quán; residual màu xám.
- Một năm dùng stacked column hoặc điểm có kích thước rõ thay vì path không có bề rộng.
- Histogram dùng các bin có cùng độ rộng; tổng số quan sát trong bin bằng số năm lọc.
- Bubble radius bắt đầu từ 0 và dùng `scaleSqrt`, kèm chú giải diện tích.
- Transition cũ bị interrupt trước cập nhật mới; khóa năm/ngành giữ danh tính DOM.

## 7. Nguồn và phạm vi xác minh

Data gốc được giữ nguyên và có SHA-256 trong validation report. Chuỗi official
growth là dữ liệu kinh tế; growth_crosscheck là bảng chẩn đoán, không phải chỉ tiêu
kinh tế thứ tám. Không có chuỗi sector real GDP nên không tính real sector growth.

Giai đoạn 1991–2024 được tự tính lại từ GDP hai năm liền nhau. Năm 1990 chỉ kiểm tra
tính nhất quán của crosscheck được gửi; chưa có dữ liệu 1989 để xác minh độc lập.

## 8. Hướng dẫn trình bày nhanh

1. Overview: chọn Agriculture, mô tả tỷ trọng giảm trong khi giá trị danh nghĩa tăng.
2. Chọn 2015–2024, mở Compare: giải thích 6,03% và 5,04% CAGR.
3. Bật common-base view: cả hai bắt đầu bằng 100, khác nhau ở thay đổi tương đối.
4. Relationships: đổi ngành và Y; nói rõ association không chứng minh causation.
5. Chọn một năm, pin, chuyển trang: các thông tin phải thống nhất.
6. Data: mở growth validation để giải thích tại sao năm 1990 có N/A ở local check.
7. Chọn một năm duy nhất để chứng minh xử lý edge case.

## 9. Phần nhóm cần tự hoàn thành

User study 3–5 người, peer review và thông tin repository nộp bài chưa được giả lập.
Ghi kết quả thật vào `EVALUATION_TEMPLATE.csv`, kể cả lần làm sai hoặc cần hỗ trợ.
Ngưỡng 80% là mục tiêu của proposal, không phải kết quả đã đạt được.
