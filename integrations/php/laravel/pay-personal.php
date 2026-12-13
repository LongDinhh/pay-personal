<?php

// Copy to config/pay-personal.php in the receiving Laravel application.
return [
    'source' => env('PAY_PERSONAL_SOURCE'),
    'secret' => env('PAY_PERSONAL_SECRET'),
    'bank' => env('PAY_PERSONAL_BANK'),
    'account' => env('PAY_PERSONAL_ACCOUNT'),
];
