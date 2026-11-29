# 🏎️ Hand Racer: đua xe bằng tay hoặc khuôn mặt

Game đua xe giả 3D chạy trên trình duyệt. Bạn lái ô tô hoặc xe máy bằng **hai bàn tay** (như cầm vô lăng) hoặc bằng **khuôn mặt** trước webcam.

Phần AI dùng hai mô hình của Google, chạy ngay trên máy bạn, ảnh camera không gửi đi đâu:
- [MediaPipe Gesture Recognizer](https://developers.google.com/edge/mediapipe/solutions/vision/gesture_recognizer) để nhận cử chỉ tay;
- [MediaPipe Face Landmarker](https://developers.google.com/edge/mediapipe/solutions/vision/face_landmarker) để đọc khuôn mặt.

### 👉 [Chơi ngay trên trình duyệt](https://theluu.github.io/CV-CarRacing/)

![Gameplay](docs/screenshots/gameplay.gif)

---

## Ảnh chụp màn hình

**Garage: chọn xe, màu sơn, địa hình, số tay đua, số vòng, độ khó, góc nhìn, cách điều khiển**

![Garage](docs/screenshots/garage.png)

| | |
|:---:|:---:|
| ![Núi hoàng hôn](docs/screenshots/race-sunset.png) **Núi hoàng hôn**: xe thể thao, góc nhìn sau xe | ![Thành phố đêm](docs/screenshots/race-city.png) **Thành phố đêm**: F1, góc nhìn buồng lái |
| ![Sa mạc](docs/screenshots/race-desert.png) **Sa mạc**: xe máy, góc nhìn buồng lái | ![Đèo tuyết](docs/screenshots/race-snow.png) **Đèo tuyết**: SUV, góc nhìn sau xe |

**Về đích: bục nhận giải và bảng kết quả**

![Kết quả](docs/screenshots/results.png)

---

## Cách hoạt động

```mermaid
flowchart LR
    A[Webcam] --> W[Web Worker]
    W -->|Bằng tay| G[Gesture Recognizer<br/>21 điểm mốc mỗi tay<br/>+ tên cử chỉ]
    W -->|Bằng mặt| F[Face Landmarker<br/>478 điểm mốc<br/>+ 52 blendshape]
    G --> S[Góc đường nối hai lòng bàn tay → lái<br/>✊ ga · 🖐 phanh · 👍 nitro]
    F --> T[Góc đường nối hai khóe mắt → lái<br/>há miệng → phanh · nhướn mày → nitro]
    S --> R[Game đua xe giả 3D]
    T --> R
```

- **Mô hình AI**: các mạng nơ-ron học sâu đã huấn luyện sẵn (học có giám sát). Mô hình làm ba việc:
  1. phát hiện bàn tay hoặc khuôn mặt;
  2. dự đoán tọa độ các điểm mốc;
  3. phân loại cử chỉ tay, hoặc chấm điểm biểu cảm khuôn mặt.
- **Logic điều khiển** là luật viết tay dựa trên các điểm mốc: góc lái, vùng chết, làm mượt, giữ cử chỉ thêm một lúc để không chập chờn.
- **Đồ họa**: Canvas 2D theo kiểu đua xe giả 3D chiếu phối cảnh từng đoạn đường, không dùng thư viện game.

## Chạy trên máy

```bash
git clone https://github.com/theluu/CV-CarRacing.git
cd CV-CarRacing
python3 -m http.server 8000
```

Mở http://localhost:8000 bằng Chrome hoặc Safari, bấm **Bật camera và đua** rồi cho phép truy cập camera. Không có camera thì bấm **Đua bằng bàn phím**.
- Trang phải mở qua `localhost` hoặc https. Mở thẳng file `index.html` thì camera không hoạt động.
- Lần đầu chạy cần có mạng để tải MediaPipe và mô hình (khoảng 4–8 MB) từ CDN.

## Garage (màn hình chọn)

| Tùy chọn | Lựa chọn |
|---|---|
| Loại xe | Thể thao · F1 (nhanh nhất) · SUV (chịu va chạm tốt) · Xe máy (lách giỏi). Có ảnh xe xoay 3D và chỉ số tốc độ / tăng tốc / bẻ lái |
| Màu sơn | 9 màu |
| Địa hình | Núi hoàng hôn · Thành phố đêm (đèn neon, đèn pha) · Sa mạc · Đèo tuyết (tuyết rơi). Mỗi địa hình có đường đua riêng |
| Số tay đua | 1 (chạy một mình) · 4 · 6 · 8, tính cả bạn |
| Số vòng | 1 · 2 · 3 · 5 |
| Độ khó | Dễ · Thường · Khó (đối thủ nhanh hơn, nhiều xe cộ hơn) |
| Góc nhìn | Buồng lái · Sau xe |
| Điều khiển bằng camera | Bằng tay · Bằng mặt |

## Trong cuộc đua

- Xuất phát sau cùng trên lưới, có đèn hiệu đỏ → xanh.
- Bảng xếp hạng trực tiếp, hạng hiện tại, bản đồ nhỏ, tên và thứ hạng trên đầu từng đối thủ.
- Thông báo khi vượt lên / tụt hạng, biểu ngữ "VÒNG CUỐI".
- Về đích: bục nhận giải, bảng kết quả, pháo giấy cho top 3, pháo hoa và nhạc chiến thắng khi về nhất.
- Hiệu ứng: khói lốp khi phanh gấp, bụi khi ra khỏi đường, tia lửa khi va chạm, nitro làm màn hình "lao" tới, viền tối, đèn pha ban đêm.
- Nút ❚❚ hoặc Esc để tạm dừng: đổi góc nhìn, đua lại, hoặc về garage.

## Điều khiển

### Bằng tay

| Tay | Tác dụng |
|---|---|
| Nắm hai tay (✊ ✊) | Ga, giữ 1 giây để xuất phát |
| Xoay hai tay như xoay vô lăng | Lái. Góc lái là góc của đường nối hai lòng bàn tay |
| Xòe một bàn tay (🖐) | Phanh |
| Giơ ngón cái (👍), tay kia vẫn nắm | Nitro |

### Bằng mặt

| Mặt | Tác dụng |
|---|---|
| Nhìn thẳng, ngậm miệng 1 giây | Xuất phát |
| Nghiêng đầu sang trái / phải | Lái (góc của đường nối hai khóe mắt) |
| Camera thấy mặt | Xe tự tăng ga |
| Há miệng (😮) | Phanh |
| Nhướn mày (🤨) | Nitro |

### Xe máy

Ở góc nhìn buồng lái, bạn thấy ghi-đông, gương và đồng hồ, còn đường chân trời nghiêng theo xe khi vào cua.

Ở menu có thể chọn **Độ khó** (Dễ: chỉ cần đặt hai tay lên vô lăng là xe tự chạy, ít xe hơn, va chạm nhẹ hơn)
và **Góc nhìn** (Buồng lái: có vô lăng lớn và găng tay xoay theo tay bạn; Sau xe: nhìn từ phía sau xe).

Bàn phím: Esc tạm dừng · V đổi góc nhìn · B đổi loại xe · ← → lái · ↑ ga · ↓ phanh · Space nitro · Enter xuất phát · M bật/tắt tiếng.

## Tinh chỉnh

Các hằng số ở đầu `game.js`:

- `STEER_DEADZONE_DEG`: nghiêng ít hơn góc này thì xe vẫn đi thẳng.
- `STEER_MAX_DEG`: nghiêng đến góc này là đánh lái hết cỡ.
- `STEER_SMOOTHING`: số lớn thì lái nhạy hơn, số nhỏ thì mượt hơn.
- `GESTURE_LATCH_MS`: giữ cử chỉ thêm một lúc để không bị chập chờn.
- `FACE`: góc nghiêng đầu để lái (`deadzone`, `maxDeg`) và ngưỡng há miệng / nhướn mày (`mouth`, `brow`, từ 0 đến 1).
- `VEHICLES`: độ rộng, gia tốc, tốc độ tối đa và độ nhạy lái của từng loại xe.
- `DIFFICULTY`: số xe cộ, tốc độ đối thủ (`ai`) và độ khó lái cho mỗi mức.
- `THEMES` và `LAYOUTS`: màu sắc, cảnh vật và hình dạng đường đua của mỗi địa hình.

## Hiệu năng

- Nhận diện tay và mặt chạy trong Web Worker (`vision-worker.js`), không chặn việc vẽ game.
- Dòng chữ nhỏ dưới khung camera cho biết: thời gian AI xử lý mỗi khung hình, độ trễ, số khung hình AI xử lý mỗi giây, GPU/CPU, và FPS của game.
- Nếu GPU gặp lỗi, game tự chuyển sang CPU. Có thể ép dùng CPU bằng cách mở `http://localhost:8000/?ai=cpu`.

## Mẹo

- Ngồi cách camera khoảng 60–100 cm và để cả hai tay nằm trong khung hình.
- Ánh sáng phía trước mặt giúp nhận diện tốt hơn ánh sáng ngược.
- Gõ `handRacer.hand` trong console để xem dữ liệu nhận diện tay theo thời gian thực.
