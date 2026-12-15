<section lang="vi" aria-label="Thiết lập Pay Personal" style="line-height:1.5;overflow-wrap:anywhere">
    <p style="margin:0 0 .75rem">
        <strong>Chỉ dùng trên cửa hàng thử.</strong>
        Không nhập khóa API ở đây. Kết quả dưới đây chỉ kiểm tra cấu hình tại shop,
        không phải kiểm tra kết nối Pay Personal hay lịch chạy.
    </p>
    <ol style="padding-inline-start:1.5rem;margin:0">
        @foreach ($checks as $check)
            <li style="padding:.4rem 0">
                <strong>{{ $check['title'] }}</strong>
                <span style="display:inline-block;padding:.1rem .55rem;border-radius:.35rem;font-size:.875em;
                    {{ $check['ok'] ? 'background:#e4f5ec;color:#125637' : 'background:#fff2d7;color:#734000' }}">
                    {{ $check['ok'] ? 'Đạt' : 'Cần kiểm tra' }}
                </span>
                @if (!$check['ok'])
                    <div>{{ $check['hint'] }}</div>
                @endif
            </li>
        @endforeach
    </ol>
    <details style="margin-top:.6rem;border-top:1px solid currentColor">
        <summary style="cursor:pointer;min-height:44px;padding:.65rem 0;font-weight:600">Thử một đơn và đặt lịch đối soát</summary>
        <p>Đăng nhập tài khoản thử, đặt một đơn VND không tính phí thanh toán. Kiểm tra trang VietQR, không chuyển tiền thật.</p>
        <p>Thay 42 bằng ID nội bộ của đơn Botble. Lệnh có thể ghi nhận thanh toán:</p>
        <code dir="ltr" style="white-space:normal;overflow-wrap:anywhere">php artisan pay-personal:reconcile 42</code>
        <p style="margin-top:.75rem">Từ thư mục gốc Botble, đặt lịch chạy mỗi phút, không chạy chồng. Mỗi lượt kiểm tra tối đa 10 đơn đang chờ:</p>
        <code dir="ltr" style="white-space:normal;overflow-wrap:anywhere">php artisan pay-personal:reconcile</code>
    </details>
    <details>
        <summary style="cursor:pointer;min-height:44px;padding:.65rem 0;font-weight:600">Đơn chưa cập nhật?</summary>
        <p><strong>waiting:</strong> Kiểm tra lịch và quyền đọc liên kết. Không yêu cầu khách chuyển lại.</p>
        <p><strong>review:</strong> So sánh tiền, mã đơn, tài khoản và thời điểm ở cả hai bên. Lệnh không tự xử lý lại.</p>
        <p><strong>creating / processing:</strong> Nếu bị gián đoạn, tra mã đã lưu trước khi can thiệp. Không xóa dòng hoặc gọi lại hook.</p>
        <p><strong>done:</strong> Kiểm tra bản ghi thanh toán gắn đúng đơn. Trạng thái này không xác nhận giao hàng.</p>
    </details>
</section>
