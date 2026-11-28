# Hand Racer

Game đua xe giả 3D chạy trên trình duyệt. Bạn lái xe bằng hai bàn tay trước webcam, nhờ
[MediaPipe Gesture Recognizer](https://developers.google.com/edge/mediapipe/solutions/vision/gesture_recognizer).

## Chạy

```bash
cd hand-racer
python3 -m http.server 8000
```

Mở http://localhost:8000 bằng Chrome hoặc Safari, bấm **Bật camera và chơi**, rồi cho phép truy cập camera.
Trang phải được mở qua `localhost` (hoặc https). Mở thẳng file `index.html` thì camera không hoạt động.
Lần đầu chạy cần có mạng để tải MediaPipe và mô hình (khoảng 8 MB) từ CDN.

## Điều khiển

| Tay | Tác dụng |
|---|---|
| Nắm hai tay (✊ ✊) | Ga, giữ 1 giây để xuất phát |
| Xoay hai tay như xoay vô lăng | Lái. Góc lái là góc của đường nối hai lòng bàn tay |
| Xòe một bàn tay (🖐) | Phanh |
| Giơ ngón cái (👍), tay kia vẫn nắm | Nitro |

Ở menu có thể chọn **Độ khó** (Dễ: chỉ cần đặt hai tay lên vô lăng là xe tự chạy, ít xe hơn, va chạm nhẹ hơn)
và **Góc nhìn** (Buồng lái: có vô lăng lớn và găng tay xoay theo tay bạn; Sau xe: nhìn từ phía sau xe).

Bàn phím: V đổi góc nhìn · ← → lái · ↑ ga · ↓ phanh · Space nitro · Enter xuất phát · M bật/tắt tiếng.

## Tinh chỉnh

Các hằng số ở đầu `game.js`:

- `STEER_DEADZONE_DEG`: nghiêng ít hơn góc này thì xe vẫn đi thẳng.
- `STEER_MAX_DEG`: nghiêng đến góc này là đánh lái hết cỡ.
- `STEER_SMOOTHING`: số lớn thì lái nhạy hơn, số nhỏ thì mượt hơn.
- `GESTURE_LATCH_MS`: giữ cử chỉ thêm một lúc để không bị chập chờn.

## Hiệu năng

- Nhận diện tay chạy trong Web Worker (`hand-worker.js`), không chặn việc vẽ game.
- Dòng chữ nhỏ dưới khung camera cho biết: thời gian AI xử lý mỗi khung hình, độ trễ, số khung hình AI xử lý mỗi giây, GPU/CPU, và FPS của game.
- Nếu GPU gặp lỗi, game tự chuyển sang CPU. Có thể ép dùng CPU bằng cách mở `http://localhost:8000/?ai=cpu`.

## Mẹo

- Ngồi cách camera khoảng 60–100 cm và để cả hai tay nằm trong khung hình.
- Ánh sáng phía trước mặt giúp nhận diện tốt hơn ánh sáng ngược.
- Gõ `handRacer.hand` trong console để xem dữ liệu nhận diện tay theo thời gian thực.
