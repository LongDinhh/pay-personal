<li class="list-group-item" lang="vi" style="min-width:0;overflow-wrap:anywhere">
    <input class="magic-radio js_payment_method" type="radio" name="payment_method"
           id="payment_pay_personal_botble" value="pay_personal_botble"
           aria-describedby="ppb-notice"
           @checked(($selecting ?? null) === 'pay_personal_botble')>
    <label for="payment_pay_personal_botble"
           style="display:inline-block;box-sizing:border-box;max-width:calc(100% - 2rem);min-height:44px;padding-block:.55rem;vertical-align:middle;cursor:pointer;white-space:normal">
        <strong>Pay Personal · Chuyển khoản VietQR</strong>
    </label>
    <p id="ppb-notice" style="margin:0;line-height:1.5">
        <strong>Chế độ thử. Không chuyển tiền thật.</strong>
        Chỉ áp dụng cho một đơn VND khi đã đăng nhập.
    </p>
    <div class="payment_pay_personal_botble_wrap payment_collapse_wrap"
         style="display: {{ ($selecting ?? null) === 'pay_personal_botble' ? 'block' : 'none' }};">
        <div style="margin-top:.75rem;padding:.85rem 1rem;background:#f2f8f6;color:#183e35;border:1px solid #bed9d1;border-radius:.7rem;line-height:1.55">
            <ol style="padding-inline-start:1.4rem;margin:0">
                <li><strong>Đặt đơn.</strong> Trang VietQR sẽ mở tại
                    <bdi dir="ltr" style="font-weight:600;overflow-wrap:anywhere">{{ parse_url(config('pay-personal-botble.origin'), PHP_URL_HOST) }}</bdi>
                </li>
                <li style="margin-top:.45rem"><strong>Kiểm tra</strong> người nhận, số tiền và nội dung chuyển khoản. Liên kết có hạn 30 phút từ lúc tạo.</li>
                <li style="margin-top:.45rem"><strong>Quay lại đơn hàng</strong> để xem kết quả sau khi cửa hàng đối soát.</li>
            </ol>
            <details style="border-top:1px solid #bed9d1;margin-top:.75rem">
                <summary style="cursor:pointer;min-height:44px;padding:.65rem 0;font-weight:600">Mã hết hạn hoặc đơn vẫn chờ?</summary>
                <p style="margin:0;color:inherit">Dừng thao tác và gửi mã đơn cho cửa hàng kiểm tra. Nếu đã chuyển, không chuyển lại. Không gửi mật khẩu hay mã OTP.</p>
            </details>
        </div>
    </div>
</li>
