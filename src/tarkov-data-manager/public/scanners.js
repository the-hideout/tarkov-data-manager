let table = false;

$(document).ready(function () {
    M.Tooltip.init($('.tooltipped'));
    M.Modal.init($('.modal'));

    $('a.edit-item-save').click(function(event){
        const form = $('#modal-edit-item').find('form').first();
        const formData = form.serialize();
        $.ajax({
            type: "POST",
            url: form.attr('action'),
            data: formData,
            dataType: "json"
          }).done(function (data) {
            new M.Toast({text: data.message});
            if (data.errors.length > 0) {
                for (let i = 0; i < data.errors.length; i++) {
                    new M.Toast({text: data.errors[i]});
                }
            }
          });
        M.Modal.getInstance(document.getElementById('modal-edit-item')).close();
    });

    const columns = [
        {
            data: 'username',
            render: (data, type, user) => {
                if (type === 'display') {
                    const username = escapeHtml(data);
                    return `
                        <div>${username}</div>
                        <div>
                            <a href="#" class="waves-effect waves-light btn-small tonal edit-user tooltipped" data-tooltip="Edit" data-username="${username}" data-password="${escapeHtml(user.password)}" data-id="${escapeHtml(user.id)}" data-max_scanners="${escapeHtml(user.max_scanners)}"><i class="material-icons">edit</i></a>
                            <a href="#" class="waves-effect waves-light btn-small tonal delete-user tooltipped" data-tooltip="Delete" data-username="${username}"><i class="material-icons">delete</i></a>
                        </div>
                    `;
                }
                return data;
            }
        },
        {
            data: 'password',
            render: (data, type, user) => {
                if (type === 'display') {
                    return `
                        <div>
                            <div class="password-holder hidden">${data.replace(/./g, '*')}</div>
                            <div>
                                <a href="#" class="waves-effect waves-light btn-small tonal show-password tooltipped" data-tooltip="Show" data-password="${escapeHtml(data)}"><i class="material-icons">remove_red_eye</i></a>
                                <a href="#" class="waves-effect waves-light btn-small tonal copy-password tooltipped" data-tooltip="Copy" data-password="${escapeHtml(data)}"><i class="material-icons">content_copy</i></a>
                            </div>
                        </div>
                    `;
                }
                return data;
            }
        },
        {
            data: 'scanners',
            render: (data, type, user) => {
                if (type === 'display') {
                    const scannerDivs = [];
                    for (const scanner of data) {
                        scannerDivs.push(`<div><a href="#" class="waves-effect waves-light tooltipped edit-scanner" data-tooltip="Edit ${escapeHtml(scanner.name)}" data-id="${escapeHtml(scanner.id)}" data-flags="${escapeHtml(scanner.flags)}">${escapeHtml(scanner.name)}</a></div>`);
                        //scannerDivs.push(`<div>${scanner.name}</div>`);
                    }
                    return `
                        <div>
                            ${scannerDivs.join('\n                            ')}
                        </div>
                    `;
                }
                return data.map(scanner => {
                    return scanner.id+'_'+scanner.name;
                }).join(',');
            }
        },
        {
            data: 'flags',
            render: (data, type, user) => {
                if (type === 'display') {
                    let markupString = '<div class="row">';
                    for(const flagName in userFlags){
                        if (flagName === 'disabled') continue;
                        const flagValue = userFlags[flagName];
                        const flagLabel = flagName.replace(/[A-Z]/g, capLetter => {
                            return ' '+capLetter.toLowerCase();
                        });
                        markupString = `${markupString}
                        <div class="col s12 l6 xl4 xxl3">
                            <label for="${user.id}-${[flagName]}">
                                <input type="checkbox" class="user-flag" id="${user.id}-${[flagName]}" value="${flagValue}" data-id="${user.id}" ${data & flagValue ? 'checked' : ''} />
                                <span>${flagLabel}</span>
                            </label>
                        </div>`;
                    }
                    return `${markupString}</div>`;
                }
                return data;
            }
        },
        {
            data: 'disabled',
            render: (data, type, user) => {
                if (type === 'display') {
                    return `
                    <label for="${user.id}-disabled">
                        <input type="checkbox" class="user-disabled" id="${user.id}-disabled" value="1" data-id="${user.id}" ${data ? 'checked' : ''} />
                        <span></span>
                    </label>
                    `;
                }
                return data;
            }
        }
    ];

    table = $('table.main').DataTable({
        pageLength: 25,
        order: [[0, 'asc']],
        ajax: {
            url: '/scanners/get-users',
            dataSrc: ''
        },
        columns: columns,
        autoWidth: false,
        drawCallback: (settings) => {
            M.AutoInit();

            $('.edit-user').off('click');
            $('.edit-user').click(function (event) {
                let target = $(event.target);
                if (target[0].nodeName === 'I') target = target.parent();
                $('#modal-edit-user .username').val(target.data('username'));
                $('#modal-edit-user .user_id').val(target.data('id'));
                $('#modal-edit-user .password').val(target.data('password'));
                $('#modal-edit-user .max_scanners').val(target.data('max_scanners'));
                $('#modal-edit-user .user_disabled').prop('checked', target.closest('tr').find('.user-disabled').first().prop('checked'));
                const form = $('#modal-edit-user').find('form').first();
                form.attr('action', '/scanners/edit-user');
                M.Modal.getInstance(document.getElementById('modal-edit-user')).open();
                //M.updateTextFields();
                $('#modal-edit-user .username').focus();
            });

            $('.delete-user').click(function (event) {
                let target = $(event.target);
                if (target[0].nodeName === 'I') target = target.parent();
                postData('/scanners/delete-user', {username: target.data('username')}).then(data => {
                    if (data.errors.length > 0) {
                        for (let i = 0; i < data.errors.length; i++) {
                            new M.Toast({text: data.errors[i]});
                        }
                        return;
                    }
                    table.ajax.reload();
                });
            });

            $('input.user-disabled').off('change');
            $('input.user-disabled').change((event) => {
                if(event.target.getAttribute('type') !== 'checkbox'){
                    return true;
                }
            
                const dataUpdate = {
                    user_id: event.target.dataset.id,
                    user_disabled: event.target.checked,
                }
            
                postData('/scanners/edit-user', dataUpdate).then(data => {
                    if (data.errors.length > 0) {
                        for (let i = 0; i < data.errors.length; i++) {
                            new M.Toast({text: data.errors[i]});
                        }
                        return;
                    }
                });
            });

            $('.show-password').off('click');
            $('.show-password').click(function (event) {
                let target = $(event.target);
                if (target[0].nodeName === 'I') target = target.parent();
                const pw = target.data('password');
                const holder = target.parent().parent().find('.password-holder').first();
                if (holder.hasClass('hidden')) {
                    holder.text(pw);
                    holder.removeClass('hidden');
                } else {
                    holder.text(pw.replace(/./g, '*'));
                    holder.addClass('hidden');
                }
            });

            $('.copy-password').off('click');
            $('.copy-password').click(function (event) {
                let target = $(event.target);
                if (target[0].nodeName === 'I') target = target.parent();
                const pw = target.data('password');
                navigator.clipboard.writeText(pw);
            });

            $('.edit-scanner').off('click');
            $('.edit-scanner').click(function (event) {
                let target = $(event.target);
                //if (target[0].nodeName === 'I') target = target.parent();
                const flagChecks = $('#modal-edit-scanner input.scanner-flag');
                const scannerFlags = parseInt(target.data('flags'));
                for (const check of flagChecks) {
                    checkValue = parseInt(check.value);
                    $(check).prop('checked', scannerFlags & checkValue);
                }
                const id = $(event.target).data('id');
                $('#modal-edit-scanner input.scanner-flag').off('change');
                $('#modal-edit-scanner input.scanner-flag').change((changedEvent) => {
                    if(changedEvent.target.getAttribute('type') !== 'checkbox'){
                        return true;
                    }
                    const checkedFlags = $(changedEvent.target).closest('form').find('input.scanner-flag:checked');
                    let flags = 0;
                    for (const check of checkedFlags) {
                        flags |= Number($(check).val());
                    }
                
                    const dataUpdate = {
                        id: id,
                        flags: flags
                    }
                
                    postData('/scanners/scanner-flags', dataUpdate).then(data => {
                        if (data.errors.length > 0) {
                            for (let i = 0; i < data.errors.length; i++) {
                                new M.Toast({text: data.errors[i]});
                            }
                        }
                    });
                });
                $('#modal-edit-scanner .scanner-name').text(target.text());
                M.Modal.getInstance(document.getElementById('modal-edit-scanner')).open();
            });

            $('input.user-flag').off('change');
            $('input.user-flag').change((event) => {
                if(event.target.getAttribute('type') !== 'checkbox'){
                    return true;
                }
                const checkedFlags = $(event.target).closest('td').find('input.user-flag:checked');
                let flags = 0;
                for (const check of checkedFlags) {
                    flags |= Number($(check).val());
                }
            
                const id = $(event.target).data('id');
                const dataUpdate = {
                    id: id,
                    flags: flags
                }
            
                postData('/scanners/user-flags', dataUpdate).then(data => {
                    if (data.errors.length > 0) {
                        for (let i = 0; i < data.errors.length; i++) {
                            new M.Toast({text: data.errors[i]});
                        }
                    }
                });
            });
        }
    });

    $('#modal-edit-user .edit-user-save').click(function(event) {
        const form = $('#modal-edit-user').find('form').first();
        const formData = form.serialize();
        $.ajax({
            type: "POST",
            url: form.attr('action'),
            data: formData,
            dataType: "json"
        }).done(function (data) {
            new M.Toast({text: data.message});
            if (data.errors.length > 0) {
                for (let i = 0; i < data.errors.length; i++) {
                    new M.Toast({text: data.errors[i]});
                }
            } else {
                M.Modal.getInstance(document.getElementById('modal-edit-user')).close();
                table.ajax.reload();
            }
        });
    });

    $('a.add-user').click(function(event) {
        $('#modal-edit-user .username').val('');
        $('#modal-edit-user .password').val('');
        $('#modal-edit-user .user_disabled').prop('checked', false);
        const form = $('#modal-edit-user').find('form').first();
        form.attr('action', '/scanners/add-user');
        M.Modal.getInstance(document.getElementById('modal-edit-user')).open();
        $('#modal-edit-user .username').focus();
    });
});
