<li class="list-group-item">
    <input class="magic-radio js_payment_method" type="radio" name="payment_method"
           id="payment_pay_personal_botble" value="pay_personal_botble"
           @checked(($selecting ?? null) === 'pay_personal_botble')>
    <label for="payment_pay_personal_botble">Pay Personal · Chuyển khoản VietQR</label>
    <div class="payment_pay_personal_botble_wrap payment_collapse_wrap"
         style="display: {{ ($selecting ?? null) === 'pay_personal_botble' ? 'block' : 'none' }};">
        <p>Quét mã ở trang tiếp theo. Kiểm tra tài khoản, giữ nguyên nội dung và chuyển đúng số tiền một lần.</p>
    </div>
</li>
